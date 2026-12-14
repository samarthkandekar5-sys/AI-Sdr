import { NextResponse } from "next/server";
import { z } from "zod";
import { rewriteColdEmail, exactWordCount } from "@/lib/agents/copywriter";
import { apiErrorResponse } from "@/lib/api-error";
import { LeadResearchSchema } from "@/lib/schemas/sdr";
import { createAdminClient } from "@/lib/supabase/server";

export const maxDuration = 60;

const RewriteRequestSchema = z.object({ instruction: z.string().trim().min(1).max(500) });
export async function POST(request: Request, context: RouteContext<"/api/leads/[id]/rewrite">) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid lead id." }, { status: 400 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = RewriteRequestSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    const admin = createAdminClient();
    const { data: lead, error } = await admin.from("leads").select("*").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!lead) return NextResponse.json({ error: "Lead not found." }, { status: 404 });
    if (!lead.generated_subject || !lead.generated_email) return NextResponse.json({ error: "This lead does not have a draft to rewrite." }, { status: 400 });
    const { data: client, error: clientError } = await admin.from("clients").select("*").eq("id", lead.client_id).maybeSingle();
    if (clientError || !client) return NextResponse.json({ error: clientError?.message ?? "Client not found." }, { status: 404 });
    const summary = LeadResearchSchema.safeParse(lead.research_summary);
    if (!summary.success || !summary.data.has_sufficient_data) return NextResponse.json({ error: "Verified research is required before rewriting this draft." }, { status: 400 });
    const existingExtras = summary.data.sequence_extras ?? {};
    const draft = await rewriteColdEmail(
      lead,
      client,
      summary.data,
      {
        subject: lead.generated_subject,
        body: lead.generated_email,
        follow_up_body: lead.follow_up_body ?? "",
        touch3_body: existingExtras.touch3_body ?? "",
        touch4_body: existingExtras.touch4_body ?? "",
        word_count: lead.word_count ?? exactWordCount(lead.generated_email),
      },
      parsed.data.instruction,
    );
    const rawSummary = lead.research_summary && typeof lead.research_summary === "object" && !Array.isArray(lead.research_summary)
      ? (lead.research_summary as Record<string, unknown>)
      : {};
    const updatedSummary = {
      ...rawSummary,
      sequence_extras: {
        ...existingExtras,
        touch3_body: draft.touch3_body || existingExtras.touch3_body || "",
        touch4_body: draft.touch4_body || existingExtras.touch4_body || "",
      },
    };
    const { data: updated, error: updateError } = await admin.from("leads").update({
      generated_subject: draft.subject,
      generated_email: draft.body,
      follow_up_body: draft.follow_up_body,
      word_count: draft.word_count,
      research_summary: updatedSummary,
      updated_at: new Date().toISOString(),
    }).eq("id", id).select().single();
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });
    return NextResponse.json({ lead: updated });
  } catch (error) { return apiErrorResponse(error); }
}
