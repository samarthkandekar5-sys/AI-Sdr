import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import type { GmailAccount } from "@/lib/supabase/types";

export type GmailCredentials = { name: string; email: string; appPassword: string };

export type MailboxCredentialsInput =
  | {
      account_type: "gmail";
      name: string;
      email: string;
      password: string;
    }
  | {
      account_type: "smtp";
      name: string;
      email: string;
      password: string;
      smtp_host: string;
      smtp_port: number;
      smtp_secure: boolean;
      smtp_username?: string;
      imap_host?: string;
      imap_port?: number;
      imap_secure?: boolean;
    };

export type GmailVerification = { ok: true; cleanPassword: string } | { ok: false; error: string };

const gmailErrorMessage = "Google rejected this Gmail or App Password. Check 2-Step Verification and 16-digit App Password.";

export function cleanGmailError(error: unknown) {
  const detail = error && typeof error === "object" ? (error as { code?: unknown; responseCode?: unknown }) : {};
  const message = error instanceof Error ? error.message.trim() : "";
  if (detail.responseCode === 535 || detail.responseCode === 534 || detail.code === "EAUTH") {
    return message ? `${gmailErrorMessage} Details: ${message}` : gmailErrorMessage;
  }
  return message ? `Mailbox connection failed: ${message}` : "Mailbox connection failed due to an unknown error.";
}

function cleanSmtpError(error: unknown, label: string) {
  const detail = error && typeof error === "object" ? (error as { code?: unknown; responseCode?: unknown }) : {};
  const message = error instanceof Error ? error.message.trim() : "Connection rejected";
  if (detail.responseCode === 535 || detail.responseCode === 534 || detail.code === "EAUTH") {
    return `${label} authentication failed — verify username/email and password (${message}).`;
  }
  return `${label} verification failed: ${message}`;
}

function isPrivateIp(ip: string): boolean {
  if (ip === "::1" || ip === "::" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function assertPublicMailHost(host: string, label: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const cleanHost = host.trim().toLowerCase();
  if (!cleanHost || cleanHost === "localhost" || cleanHost.endsWith(".local") || cleanHost.endsWith(".internal")) {
    return { ok: false, error: `${label} host "${host}" is not a valid public mail server.` };
  }
  if (isIP(cleanHost)) {
    return isPrivateIp(cleanHost)
      ? { ok: false, error: `${label} host cannot point to a private or local IP address.` }
      : { ok: true };
  }
  try {
    const resolved = await lookup(cleanHost, { all: true });
    if (!resolved.length) return { ok: false, error: `${label} host "${cleanHost}" could not be resolved.` };
    if (resolved.some((entry) => isPrivateIp(entry.address))) {
      return { ok: false, error: `${label} host "${cleanHost}" resolves to a private network address.` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: `${label} host "${cleanHost}" could not be found in DNS.` };
  }
}

function cleanName(name: string) {
  return name.trim().replace(/[\r\n]/g, " ").replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function createTransport(opts: { host: string; port: number; secure: boolean; user: string; pass: string }) {
  return nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.secure,
    auth: { user: opts.user, pass: opts.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

async function verifyImapConnection(opts: { host: string; port: number; secure: boolean; user: string; pass: string }) {
  const imap = new ImapFlow({
    host: opts.host,
    port: opts.port,
    secure: opts.secure,
    auth: { user: opts.user, pass: opts.pass },
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  await imap.connect();
  await imap.logout().catch(() => undefined);
}

export async function verifyGmailCredentials({ name, email, appPassword }: GmailCredentials): Promise<GmailVerification> {
  return verifyMailboxCredentials({ account_type: "gmail", name, email, password: appPassword });
}

/** Verifies SMTP (and IMAP when configured) credentials live before saving any mailbox. */
export async function verifyMailboxCredentials(input: MailboxCredentialsInput): Promise<GmailVerification> {
  const cleanNameValue = input.name.trim();
  const cleanEmail = input.email.trim();
  if (!cleanNameValue || !cleanEmail) {
    return { ok: false, error: "Sender name and email address are required." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  if (input.account_type === "gmail") {
    const cleanPassword = input.password.trim().replace(/\s+/g, "");
    if (cleanPassword.length < 16) {
      return { ok: false, error: "Google App Password must contain at least 16 characters. Spaces are ignored." };
    }
    const transporter = createTransport({ host: "smtp.gmail.com", port: 465, secure: true, user: cleanEmail, pass: cleanPassword });
    try {
      await transporter.verify();
    } catch (error) {
      return { ok: false, error: cleanGmailError(error) };
    } finally {
      transporter.close();
    }
    try {
      await verifyImapConnection({ host: "imap.gmail.com", port: 993, secure: true, user: cleanEmail, pass: cleanPassword });
    } catch (error) {
      return { ok: false, error: `SMTP succeeded, but Gmail IMAP check failed (enable IMAP in Gmail settings): ${error instanceof Error ? error.message : "IMAP error"}` };
    }
    return { ok: true, cleanPassword };
  }

  const cleanPassword = input.password;
  if (!cleanPassword) return { ok: false, error: "SMTP password is required." };

  const smtpHost = input.smtp_host.trim().toLowerCase();
  const smtpHostCheck = await assertPublicMailHost(smtpHost, "SMTP");
  if (!smtpHostCheck.ok) return smtpHostCheck;

  const smtpUser = input.smtp_username?.trim() || cleanEmail;
  const smtpTransporter = createTransport({
    host: smtpHost,
    port: input.smtp_port,
    secure: input.smtp_secure,
    user: smtpUser,
    pass: cleanPassword,
  });

  try {
    await smtpTransporter.verify();
  } catch (error) {
    return { ok: false, error: cleanSmtpError(error, "SMTP") };
  } finally {
    smtpTransporter.close();
  }

  const imapHost = input.imap_host?.trim().toLowerCase();
  if (imapHost) {
    const imapHostCheck = await assertPublicMailHost(imapHost, "IMAP");
    if (!imapHostCheck.ok) return imapHostCheck;
    try {
      await verifyImapConnection({
        host: imapHost,
        port: input.imap_port ?? 993,
        secure: input.imap_secure ?? true,
        user: smtpUser,
        pass: cleanPassword,
      });
    } catch (error) {
      return { ok: false, error: cleanSmtpError(error, "SMTP passed, but IMAP") };
    }
  }

  return { ok: true, cleanPassword };
}

export async function sendViaMailbox(
  account: Pick<GmailAccount, "name" | "email" | "app_password" | "account_type" | "smtp_host" | "smtp_port" | "smtp_secure" | "smtp_username">,
  message: { to: string; subject: string; text: string; inReplyTo?: string; replyTo?: string },
) {
  const isSmtp = account.account_type === "smtp" && Boolean(account.smtp_host);
  const name = account.name.trim();
  const email = account.email.trim();
  const pass = isSmtp ? account.app_password : account.app_password.trim().replace(/\s+/g, "");
  if (!name || !email || !pass) throw new Error("Mailbox sender name, email address, and password are required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Sender email address is invalid.");
  if (!isSmtp && pass.length < 16) throw new Error("Google App Password must contain at least 16 characters.");

  const host = isSmtp ? account.smtp_host!.trim() : "smtp.gmail.com";
  const port = isSmtp ? (account.smtp_port ?? 465) : 465;
  const secure = isSmtp ? (account.smtp_secure ?? port === 465) : true;
  const user = isSmtp ? (account.smtp_username?.trim() || email) : email;

  const transporter = createTransport({ host, port, secure, user, pass });
  try {
    const subject = message.inReplyTo && !message.subject.startsWith("Re:") ? `Re: ${message.subject}` : message.subject;
    const result = await transporter.sendMail({
      from: `"${cleanName(name)}" <${email}>`,
      to: message.to,
      subject,
      text: message.text,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.inReplyTo ? { inReplyTo: message.inReplyTo, references: message.inReplyTo } : {}),
    });
    return { ok: true as const, messageId: result.messageId };
  } finally {
    transporter.close();
  }
}

export async function sendViaGmail(credentials: GmailCredentials, message: { to: string; subject: string; text: string; inReplyTo?: string }) {
  return sendViaMailbox(
    { name: credentials.name, email: credentials.email, app_password: credentials.appPassword, account_type: "gmail" },
    message,
  );
}
