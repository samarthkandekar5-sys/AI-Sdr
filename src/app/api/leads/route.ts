import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { verifyEmailMx } from "@/lib/email/deliverability";

const QuerySchema = z.object({ client_id: z.string().uuid() });
const CreateLeadSchema = z.object({
  client_id: z.string().uuid(),
  email: z.string().trim().email(),
  first_name: z.string().trim().optional().default(""),
  last_name: z.string().trim().optional().default(""),
  company_name: z.string().trim().optional().default(""),
  company_domain: z.string().trim().optional().default(""),
  job_title: z.string().trim().optional().default(""),
  linkedin_url: z.string().trim().optional().default(""),
});

const FREE_EMAIL_DOMAINS = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "protonmail.com"]);

function normalizeDomain(value: string, email: string) {
  const trimmed = value.trim();
  if (trimmed) {
    try {
      return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return trimmed.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/, 1)[0].toLowerCase();
    }
  }
  const emailDomain = email.split("@")[1]?.toLowerCase() ?? "";
  return emailDomain && !FREE_EMAIL_DOMAINS.has(emailDomain) ? emailDomain : "";
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const parsed = QuerySchema.safeParse({ client_id: params.get("client_id") });
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    const admin = createAdminClient();
    const leads = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await admin
        .from("leads")
        .select("*")
        .eq("client_id", parsed.data.client_id)
        .order("created_at", { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      leads.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }
    return NextResponse.json({ leads });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = CreateLeadSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  try {
    const admin = createAdminClient();
    const email = parsed.data.email.toLowerCase();
    const mxCheck = await verifyEmailMx(email);
    if (!mxCheck.valid) return NextResponse.json({ error: mxCheck.reason || "Email domain cannot receive mail." }, { status: 400 });
    const emailDomain = email.split("@")[1] ?? "";
    const companyDomain = normalizeDomain(parsed.data.company_domain, email);

    const checkValues = [...new Set([email, emailDomain, companyDomain].filter(Boolean))];
    const { data: suppressed, error: supError } = await admin.from("suppression_list").select("type,value").in("value", checkValues);
    if (supError) return NextResponse.json({ error: supError.message }, { status: 500 });
    const isBlocked = (suppressed ?? []).some(
      (entry) => (entry.type === "email" && entry.value === email) || (entry.type === "domain" && (entry.value === emailDomain || entry.value === companyDomain)),
    );
    if (isBlocked) return NextResponse.json({ error: "This email or domain is on your DNC Blacklist." }, { status: 400 });

    const { data: existing } = await admin.from("leads").select("id").eq("client_id", parsed.data.client_id).eq("email", email).maybeSingle();
    if (existing) return NextResponse.json({ error: "A lead with this email already exists in this workspace." }, { status: 409 });

    const firstName = parsed.data.first_name || email.split("@")[0].replace(/[^a-z0-9]/gi, " ").trim().split(/\s+/)[0] || "Lead";
    const linkedin = parsed.data.linkedin_url ? (/^https?:\/\//i.test(parsed.data.linkedin_url) ? parsed.data.linkedin_url : `https://${parsed.data.linkedin_url}`) : null;

    const { data: lead, error } = await admin.from("leads").insert({
      client_id: parsed.data.client_id,
      email,
      first_name: firstName[0].toUpperCase() + firstName.slice(1),
      last_name: parsed.data.last_name || null,
      company_name: parsed.data.company_name || null,
      company_domain: companyDomain || null,
      job_title: parsed.data.job_title || null,
      linkedin_url: linkedin,
      status: "pending",
    }).select().single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ lead }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
