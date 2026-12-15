import { resolveMx, resolveTxt } from "node:dns/promises";

export type DomainHealth = {
  domain: string;
  is_free_gmail: boolean;
  mx: boolean;
  spf: { ok: boolean; record?: string };
  dmarc: { ok: boolean; policy?: string; record?: string };
  dkim: { ok: boolean; selector?: string };
  score: number;
};

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "temp-mail.org", "10minutemail.com",
  "throwawaymail.com", "yopmail.com", "sharklasers.com", "trashmail.com",
  "getnada.com", "tempmail.com", "dispostable.com", "fakeinbox.com",
  "tempmailo.com", "mohmal.com", "maildrop.cc", "trash-mail.com", "emailondeck.com",
  "mintemail.com", "burnermail.io", "tempinbox.com",
]);

const ROLE_EMAIL_PREFIXES = new Set([
  "info", "support", "sales", "admin", "administrator", "contact", "billing",
  "noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon", "postmaster",
  "hello", "team", "office", "jobs", "careers", "hr", "marketing", "help", "enquiries", "inquiries",
]);

export function isRoleBasedEmail(email: string): { isRole: boolean; prefix?: string } {
  const localPart = email.split("@")[0]?.trim().toLowerCase() ?? "";
  if (ROLE_EMAIL_PREFIXES.has(localPart)) return { isRole: true, prefix: localPart };
  return { isRole: false };
}

const mxCache = new Map<string, { valid: boolean; expiresAt: number }>();

async function withTimeout<T>(promise: Promise<T>, ms = 2_500): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("DNS lookup timed out")), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

/** Verifies that an email domain has valid MX records and is not disposable. */
export async function verifyEmailMx(email: string): Promise<{ valid: boolean; reason?: string }> {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? "";
  if (!domain) return { valid: false, reason: "Missing email domain" };
  if (DISPOSABLE_DOMAINS.has(domain)) return { valid: false, reason: "Disposable email domain" };

  const cached = mxCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.valid ? { valid: true } : { valid: false, reason: "Domain has no valid MX records" };
  }

  try {
    const records = await withTimeout(resolveMx(domain), 2_500);
    const valid = Array.isArray(records) && records.some((r) => Boolean(r.exchange));
    mxCache.set(domain, { valid, expiresAt: Date.now() + 10 * 60_000 });
    return valid ? { valid: true } : { valid: false, reason: "Domain has no valid MX records" };
  } catch (error) {
    const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      mxCache.set(domain, { valid: false, expiresAt: Date.now() + 10 * 60_000 });
      return { valid: false, reason: `Domain ${domain} cannot receive email (${code})` };
    }
    // On transient DNS timeout, fail open so valid corporate domains are not dropped.
    return { valid: true };
  }
}

async function resolveTxtJoined(host: string): Promise<string[]> {
  try {
    const rows = await withTimeout(resolveTxt(host), 2_500);
    return rows.map((chunks) => chunks.join(""));
  } catch {
    return [];
  }
}

/** Checks MX, SPF, DMARC, and common DKIM selectors for a sending domain. */
export async function checkDomainHealth(domainInput: string): Promise<DomainHealth> {
  const domain = domainInput.trim().toLowerCase().replace(/^.*@/, "");
  const isFreeGmail = domain === "gmail.com" || domain === "googlemail.com";

  if (isFreeGmail) {
    return {
      domain,
      is_free_gmail: true,
      mx: true,
      spf: { ok: true, record: "Managed by Google (@gmail.com)" },
      dmarc: { ok: true, policy: "managed", record: "Managed by Google (@gmail.com)" },
      dkim: { ok: true, selector: "google" },
      score: 85,
    };
  }

  const [mxRecords, rootTxt, dmarcTxt, googleDkim, sel1Dkim, sel2Dkim, defaultDkim] = await Promise.all([
    withTimeout(resolveMx(domain), 2_500).catch(() => []),
    resolveTxtJoined(domain),
    resolveTxtJoined(`_dmarc.${domain}`),
    resolveTxtJoined(`google._domainkey.${domain}`),
    resolveTxtJoined(`selector1._domainkey.${domain}`),
    resolveTxtJoined(`selector2._domainkey.${domain}`),
    resolveTxtJoined(`default._domainkey.${domain}`),
  ]);

  const mx = Array.isArray(mxRecords) && mxRecords.length > 0;
  const spfRecord = rootTxt.find((txt) => txt.toLowerCase().startsWith("v=spf1"));
  const dmarcRecord = dmarcTxt.find((txt) => txt.toLowerCase().startsWith("v=dmarc1"));
  const policyMatch = dmarcRecord?.match(/\bp=([a-z]+)/i);

  const dkimMatches: Array<[string, string[]]> = [
    ["google", googleDkim],
    ["selector1", sel1Dkim],
    ["selector2", sel2Dkim],
    ["default", defaultDkim],
  ];
  const dkimFound = dkimMatches.find(([, records]) => records.some((r) => r.toLowerCase().includes("v=dkim1") || r.includes("p=")));

  let score = 0;
  if (mx) score += 25;
  if (spfRecord) score += 25;
  if (dmarcRecord) score += 25;
  if (dkimFound) score += 25;

  return {
    domain,
    is_free_gmail: false,
    mx,
    spf: { ok: Boolean(spfRecord), record: spfRecord },
    dmarc: { ok: Boolean(dmarcRecord), policy: policyMatch?.[1], record: dmarcRecord },
    dkim: { ok: Boolean(dkimFound), selector: dkimFound?.[0] },
    score,
  };
}
