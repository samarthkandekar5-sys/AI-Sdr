import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { checkDomainHealth, type DomainHealth } from "@/lib/email/deliverability";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  }
  try {
    const { data: client, error } = await createAdminClient().from("clients").select("id,sending_config").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });

    const accounts = client.sending_config?.accounts ?? [];
    const domains = [...new Set(accounts.map((a) => a.email.split("@")[1]?.toLowerCase()).filter((d): d is string => Boolean(d)))];
    const results: DomainHealth[] = await Promise.all(domains.map((domain) => checkDomainHealth(domain)));
    return NextResponse.json({ domains: results });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
