import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { cleanGmailError, sendViaMailbox, verifyMailboxCredentials } from "@/lib/email/gmail";
import { apiErrorResponse } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/server";
import { redactClientSecrets } from "@/lib/supabase/redact-client";
import type { GmailAccount, SendingConfig } from "@/lib/supabase/types";

const GmailConnectSchema = z.object({
  account_type: z.literal("gmail").optional().default("gmail"),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  app_password: z.string().trim().min(1).max(300),
});

const SmtpConnectSchema = z.object({
  account_type: z.literal("smtp"),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  password: z.string().min(1).max(300),
  smtp_host: z.string().trim().min(1).max(255),
  smtp_port: z.coerce.number().int().min(1).max(65535),
  smtp_secure: z.boolean().optional(),
  smtp_username: z.string().trim().max(255).optional().default(""),
  imap_host: z.string().trim().max(255).optional().default(""),
  imap_port: z.coerce.number().int().min(1).max(65535).optional().default(993),
  imap_secure: z.boolean().optional().default(true),
});

const ConnectSchema = z.union([SmtpConnectSchema, GmailConnectSchema]);
const AccountIdSchema = z.object({ account_id: z.string().uuid() });
const UpdateLimitSchema = z.object({
  account_id: z.string().uuid(),
  daily_limit: z.coerce.number().int().min(1).max(500),
});
type Context = { params: Promise<{ id: string }> };

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return { ok: false };
  }
}

async function findClient(id: string) {
  return createAdminClient().from("clients").select("*").eq("id", id).maybeSingle();
}

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  const json = await readJson(request);
  if (!json.ok) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  const parsed = ConnectSchema.safeParse(json.body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const input = parsed.data;
  const smtpSecure = input.account_type === "smtp" ? (input.smtp_secure ?? input.smtp_port === 465) : true;

  // Verify live SMTP + IMAP login BEFORE saving anything to database.
  const verification = await verifyMailboxCredentials(
    input.account_type === "smtp"
      ? {
          account_type: "smtp",
          name: input.name,
          email: input.email,
          password: input.password,
          smtp_host: input.smtp_host,
          smtp_port: input.smtp_port,
          smtp_secure: smtpSecure,
          smtp_username: input.smtp_username || undefined,
          imap_host: input.imap_host || undefined,
          imap_port: input.imap_port,
          imap_secure: input.imap_secure,
        }
      : {
          account_type: "gmail",
          name: input.name,
          email: input.email,
          password: input.app_password,
        },
  );
  if (!verification.ok) return NextResponse.json({ error: verification.error }, { status: 400 });

  try {
    const { data: client, error } = await findClient(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });

    const config = (client.sending_config ?? {}) as SendingConfig;
    const accounts = [...(config.accounts ?? [])];
    const email = input.email.trim();
    const existingIndex = accounts.findIndex((account) => account.email.toLowerCase() === email.toLowerCase());

    const existingAccount = existingIndex >= 0 ? accounts[existingIndex] : undefined;
    const preservedMeta = {
      daily_limit: existingAccount?.daily_limit ?? 25,
      ...(existingAccount?.sent_today_date ? { sent_today_date: existingAccount.sent_today_date } : {}),
      ...(existingAccount?.sent_today_count !== undefined ? { sent_today_count: existingAccount.sent_today_count } : {}),
      ...(existingAccount?.total_sent_count !== undefined ? { total_sent_count: existingAccount.total_sent_count } : {}),
    };

    const connectedAccount: GmailAccount =
      input.account_type === "smtp"
        ? {
            id: existingAccount ? existingAccount.id : randomUUID(),
            account_type: "smtp",
            name: input.name.trim(),
            email,
            app_password: verification.cleanPassword,
            smtp_host: input.smtp_host.trim().toLowerCase(),
            smtp_port: input.smtp_port,
            smtp_secure: smtpSecure,
            ...(input.smtp_username.trim() ? { smtp_username: input.smtp_username.trim() } : {}),
            ...(input.imap_host.trim()
              ? { imap_host: input.imap_host.trim().toLowerCase(), imap_port: input.imap_port, imap_secure: input.imap_secure }
              : {}),
            ...preservedMeta,
            verified_at: new Date().toISOString(),
          }
        : {
            id: existingAccount ? existingAccount.id : randomUUID(),
            account_type: "gmail",
            name: input.name.trim(),
            email,
            app_password: verification.cleanPassword,
            ...preservedMeta,
            verified_at: new Date().toISOString(),
          };

    if (existingIndex >= 0) accounts[existingIndex] = connectedAccount;
    else accounts.push(connectedAccount);

    const { data: updated, error: updateError } = await createAdminClient()
      .from("clients")
      .update({
        sending_config: {
          ...config,
          provider: "gmail",
          accounts,
          active_account_id: connectedAccount.id,
          auto_push_on_approve: true,
        },
      })
      .eq("id", id)
      .select()
      .single();
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });

    return NextResponse.json({
      client: redactClientSecrets(updated),
      account: { ...connectedAccount, app_password: "", app_password_configured: true },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  const json = await readJson(request);
  if (!json.ok) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  const parsed = AccountIdSchema.safeParse(json.body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  try {
    const { data: client, error } = await findClient(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const config = (client.sending_config ?? {}) as SendingConfig;
    const account = config.accounts?.find((item) => item.id === parsed.data.account_id);
    if (!account) return NextResponse.json({ error: "Connected email account not found." }, { status: 404 });

    await sendViaMailbox(account, {
      to: account.email,
      subject: "Signaldesk connection test",
      text: `This is a live test email from your Signaldesk client workspace (${client.name}). Your ${account.account_type === "smtp" ? `SMTP (${account.smtp_host})` : "Gmail"} connection is working.`,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: cleanGmailError(error) }, { status: 400 });
  }
}

export async function PATCH(request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  const json = await readJson(request);
  if (!json.ok) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  const parsed = UpdateLimitSchema.safeParse(json.body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  try {
    const { data: client, error } = await findClient(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const config = (client.sending_config ?? {}) as SendingConfig;
    const accounts = config.accounts ?? [];
    if (!accounts.some((account) => account.id === parsed.data.account_id)) {
      return NextResponse.json({ error: "Connected email account not found." }, { status: 404 });
    }
    const updatedAccounts = accounts.map((account) =>
      account.id === parsed.data.account_id ? { ...account, daily_limit: parsed.data.daily_limit } : account,
    );
    const { data: updated, error: updateError } = await createAdminClient()
      .from("clients")
      .update({ sending_config: { ...config, accounts: updatedAccounts } })
      .eq("id", id)
      .select()
      .single();
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });
    return NextResponse.json({ client: redactClientSecrets(updated) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  const json = await readJson(request);
  if (!json.ok) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  const parsed = AccountIdSchema.safeParse(json.body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  try {
    const { data: client, error } = await findClient(id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const config = (client.sending_config ?? {}) as SendingConfig;
    const accounts = (config.accounts ?? []).filter((account) => account.id !== parsed.data.account_id);
    if (accounts.length === (config.accounts ?? []).length) {
      return NextResponse.json({ error: "Connected email account not found." }, { status: 404 });
    }
    const activeId = accounts.some((account) => account.id === config.active_account_id)
      ? config.active_account_id!
      : accounts[0]?.id ?? "";
    const { data: updated, error: updateError } = await createAdminClient()
      .from("clients")
      .update({
        sending_config: {
          ...config,
          provider: accounts.length ? "gmail" : "manual_export",
          accounts,
          active_account_id: activeId,
          auto_push_on_approve: accounts.length ? config.auto_push_on_approve : false,
        },
      })
      .eq("id", id)
      .select()
      .single();
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });
    return NextResponse.json({ client: redactClientSecrets(updated) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
