import { NextResponse } from "next/server";
import { z } from "zod";
import { apiErrorResponse } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/server";

const AddSchema = z.object({ type: z.enum(["email", "domain"]), value: z.string().trim().min(1).max(320) });
const DeleteSchema = z.object({ id: z.string().uuid().optional(), type: z.enum(["email", "domain"]).optional(), value: z.string().trim().optional() }).refine((v) => Boolean(v.id || (v.type && v.value)), "Provide id or type and value.");
function normalize(type: "email" | "domain", value: string) {
  if (type === "email") {
    const email = value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
    return email;
  }
  const stripped = value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/, 1)[0].toLowerCase();
  if (!stripped || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(stripped)) throw new Error("Enter a valid company domain, such as acme.com.");
  return stripped;
}

export async function GET() {
  try {
    const { data, error } = await createAdminClient().from("suppression_list").select("*").order("created_at", { ascending: false }).limit(2000);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ entries: data });
  } catch (error) { return apiErrorResponse(error); }
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = AddSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  let value: string;
  try { value = normalize(parsed.data.type, parsed.data.value); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid suppression entry." }, { status: 400 }); }
  try {
    const { data, error } = await createAdminClient().from("suppression_list").upsert({ type: parsed.data.type, value }, { onConflict: "type,value", ignoreDuplicates: true }).select().maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) {
      const existing = await createAdminClient().from("suppression_list").select("*").eq("type", parsed.data.type).eq("value", value).single();
      if (existing.error) return NextResponse.json({ error: existing.error.message }, { status: 500 });
      return NextResponse.json({ entry: existing.data, already_present: true });
    }
    return NextResponse.json({ entry: data }, { status: 201 });
  } catch (error) { return apiErrorResponse(error); }
}

export async function DELETE(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = DeleteSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    let query = createAdminClient().from("suppression_list").delete();
    if (parsed.data.id) query = query.eq("id", parsed.data.id);
    else {
      let value: string;
      try { value = normalize(parsed.data.type!, parsed.data.value!); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid suppression entry." }, { status: 400 }); }
      query = query.eq("type", parsed.data.type!).eq("value", value);
    }
    const { error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ deleted: true });
  } catch (error) { return apiErrorResponse(error); }
}
