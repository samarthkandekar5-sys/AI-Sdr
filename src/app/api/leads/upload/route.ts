import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { isRoleBasedEmail, verifyEmailMx } from "@/lib/email/deliverability";

const UploadSchema = z.object({
  client_id: z.string().uuid(),
  leads: z.array(z.record(z.string(), z.string())),
  skip_role_emails: z.boolean().optional().default(true),
});
const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const freeEmailDomains = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "protonmail.com"]);

function normalizeCompanyDomain(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(candidate).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/, 1)[0].toLowerCase();
  }
}

function firstNameFromEmail(email: string) {
  const localPart = email.split("@", 1)[0] ?? "";
  const firstToken = localPart.split(/[._+-]+/).find(Boolean) ?? localPart;
  const readableName = firstToken.replace(/[^a-z0-9]/gi, "");
  return readableName ? readableName[0].toUpperCase() + readableName.slice(1).toLowerCase() : "Unknown";
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = UploadSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const cleaned: Array<Record<string, string> & { email: string }> = [];
  let invalid_skipped = 0;
  for (const rawRow of parsed.data.leads) {
    const row = Object.fromEntries(Object.entries(rawRow).map(([key, value]) => [key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""), value.trim()])) as Record<string, string>;
    const email = (row.email ?? "").toLowerCase();
    if (!validEmail.test(email)) { invalid_skipped += 1; continue; }
    row.email = email;
    const emailDomain = email.slice(email.lastIndexOf("@") + 1);
    const suppliedDomain = row.company_domain || row.website || "";
    const normalizedDomain = normalizeCompanyDomain(suppliedDomain);
    row.company_domain = normalizedDomain || (!freeEmailDomains.has(emailDomain) ? emailDomain : "");
    if (row.linkedin_url) {
      const linkedin = row.linkedin_url.trim();
      row.linkedin_url = /^https?:\/\//i.test(linkedin) ? linkedin : `https://${linkedin}`;
    }
    cleaned.push(row as Record<string, string> & { email: string });
  }

  try {
    const supabase = createAdminClient();
    const { data: blocked, error: suppressionError } = await supabase.from("suppression_list").select("type,value");
    if (suppressionError) return NextResponse.json({ error: `Could not verify suppression list; import stopped safely: ${suppressionError.message}` }, { status: 503 });
    const blockedEmails = new Set((blocked ?? []).filter((entry) => entry.type === "email").map((entry) => entry.value.toLowerCase()));
    const blockedDomains = new Set((blocked ?? []).filter((entry) => entry.type === "domain").map((entry) => entry.value.toLowerCase()));
    let suppressed_skipped = 0;
    const nonSuppressed = cleaned.filter((lead) => {
      const emailDomain = lead.email.slice(lead.email.lastIndexOf("@") + 1);
      if (blockedEmails.has(lead.email) || blockedDomains.has(emailDomain) || Boolean(lead.company_domain && blockedDomains.has(lead.company_domain))) { suppressed_skipped += 1; return false; }
      return true;
    });

    let role_skipped = 0;
    const roleFiltered = nonSuppressed.filter((lead) => {
      const roleCheck = isRoleBasedEmail(lead.email);
      if (roleCheck.isRole && (parsed.data.skip_role_emails || roleCheck.prefix === "noreply" || roleCheck.prefix === "no-reply" || roleCheck.prefix === "donotreply" || roleCheck.prefix === "do-not-reply")) {
        role_skipped += 1;
        return false;
      }
      return true;
    });

    // Verify MX records per unique email domain to prevent hard bounces on dead/disposable domains.
    const uniqueDomains = [...new Set(roleFiltered.map((lead) => lead.email.slice(lead.email.lastIndexOf("@") + 1)))];
    const domainValidity = new Map<string, boolean>();
    await Promise.all(
      uniqueDomains.map(async (domain) => {
        const res = await verifyEmailMx(`check@${domain}`);
        domainValidity.set(domain, res.valid);
      }),
    );
    const eligible = roleFiltered.filter((lead) => {
      const emailDomain = lead.email.slice(lead.email.lastIndexOf("@") + 1);
      if (domainValidity.get(emailDomain) === false) {
        invalid_skipped += 1;
        return false;
      }
      return true;
    });
    const existingEmails = new Set<string>();
    if (eligible.length) {
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data: existing, error } = await supabase.from("leads").select("email").eq("client_id", parsed.data.client_id).range(offset, offset + pageSize - 1);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        for (const row of existing ?? []) existingEmails.add(row.email.toLowerCase());
        if (!existing || existing.length < pageSize) break;
      }
    }

    const seen = new Set(existingEmails);
    const rowsToInsert: Array<{
      client_id: string;
      first_name: string | null;
      last_name: string | null;
      email: string;
      company_name: string | null;
      company_domain: string | null;
      linkedin_url: string | null;
      job_title: string | null;
      status: "pending";
    }> = [];
    let duplicates_skipped = 0;
    for (const lead of eligible) {
      if (seen.has(lead.email)) { duplicates_skipped += 1; continue; }
      seen.add(lead.email);

      const providedFirstName = lead.first_name ?? "";
      const providedLastName = lead.last_name ?? "";
      const fullName = lead.full_name || lead.name || (!providedLastName && /\s/.test(providedFirstName) ? providedFirstName : "");
      const fullNameParts = fullName.trim().split(/\s+/).filter(Boolean);
      const firstName = providedFirstName && (!/\s/.test(providedFirstName) || providedLastName)
        ? providedFirstName
        : fullNameParts[0] || providedFirstName;
      const lastName = providedLastName || fullNameParts.slice(1).join(" ");

      rowsToInsert.push({
        client_id: parsed.data.client_id,
        // The leads table requires first_name; use the email prefix when the CSV has no name.
        first_name: firstName || firstNameFromEmail(lead.email),
        last_name: lastName || null,
        email: lead.email,
        company_name: lead.company_name || null,
        company_domain: lead.company_domain || null,
        linkedin_url: lead.linkedin_url || null,
        job_title: lead.job_title || lead.title || null,
        status: "pending",
      });
    }

    if (!rowsToInsert.length) return NextResponse.json({ inserted: 0, duplicates_skipped, invalid_skipped, suppressed_skipped, role_skipped });
    const { data: inserted, error } = await supabase.from("leads").insert(rowsToInsert).select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ inserted: inserted.length, duplicates_skipped, invalid_skipped, suppressed_skipped, role_skipped });
  } catch (error) { return apiErrorResponse(error); }
}
