import { NextResponse } from "next/server";
import { z } from "zod";
import { researchLead } from "@/lib/agents/researcher";
import { generateColdEmail } from "@/lib/agents/copywriter";
import { apiErrorResponse } from "@/lib/api-error";
import { createAdminClient } from "@/lib/supabase/server";
import type { Client, Lead } from "@/lib/supabase/types";

export const maxDuration = 60;

const ProcessRequestSchema = z.object({
  client_id: z.string().uuid(),
  lead_ids: z.array(z.string().uuid()).min(1).max(100).optional(),
  limit: z.number().int().min(1).max(100).default(10),
});

type Outcome = "ready_for_review" | "insufficient_data" | "failed" | "suppressed";

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = ProcessRequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  try {
    const supabase = createAdminClient();
    const staleBefore = new Date(Date.now() - 30_000).toISOString();
    const { error: staleError } = await supabase.from("leads").update({ status: "pending", rejection_reason: "Recovered after an interrupted research run.", updated_at: new Date().toISOString() })
      .eq("client_id", parsed.data.client_id).eq("status", "researching").lt("updated_at", staleBefore);
    if (staleError) return NextResponse.json({ error: `Could not recover stale research locks: ${staleError.message}` }, { status: 500 });
    const { data: client, error: clientError } = await supabase.from("clients").select("*").eq("id", parsed.data.client_id).maybeSingle();
    if (clientError) return NextResponse.json({ error: clientError.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Client not found." }, { status: 404 });

    let leadQuery = supabase.from("leads").select("*").eq("client_id", parsed.data.client_id).order("created_at", { ascending: true });
    if (parsed.data.lead_ids) leadQuery = leadQuery.in("id", parsed.data.lead_ids).in("status", ["pending", "insufficient_data", "failed"]);
    else leadQuery = leadQuery.eq("status", "pending").limit(parsed.data.limit);
    const { data: leads, error: leadsError } = await leadQuery;
    if (leadsError) return NextResponse.json({ error: leadsError.message }, { status: 500 });

    const { data: blocked, error: suppressionError } = await supabase.from("suppression_list").select("type,value");
    if (suppressionError) return NextResponse.json({ error: `Could not verify suppression list; research stopped safely: ${suppressionError.message}` }, { status: 503 });
    const blockedEmails = new Set((blocked ?? []).filter((entry) => entry.type === "email").map((entry) => entry.value.toLowerCase()));
    const blockedDomains = new Set((blocked ?? []).filter((entry) => entry.type === "domain").map((entry) => entry.value.toLowerCase()));
    const eligible: Lead[] = [];
    const outcomes: Outcome[] = [];
    for (const lead of leads) {
      const emailDomain = lead.email.slice(lead.email.lastIndexOf("@") + 1).toLowerCase();
      if (blockedEmails.has(lead.email.toLowerCase()) || blockedDomains.has(emailDomain) || Boolean(lead.company_domain && blockedDomains.has(lead.company_domain.toLowerCase()))) {
        const { error } = await supabase.from("leads").update({ status: "rejected", rejection_reason: "Blocked by the global Do-Not-Contact list." }).eq("id", lead.id).eq("client_id", lead.client_id);
        if (error) return NextResponse.json({ error: `Could not suppress lead ${lead.id}: ${error.message}` }, { status: 500 });
        outcomes.push("suppressed");
      } else eligible.push(lead);
    }

    for (let offset = 0; offset < eligible.length; offset += 3) {
      const chunk = eligible.slice(offset, offset + 3);
      const settled = await Promise.allSettled(chunk.map((lead) => processOne(supabase, lead, client)));
      for (const result of settled) outcomes.push(result.status === "fulfilled" ? result.value : "failed");
    }

    return NextResponse.json({
      processed: outcomes.length,
      ready_for_review: outcomes.filter((outcome) => outcome === "ready_for_review").length,
      insufficient_data: outcomes.filter((outcome) => outcome === "insufficient_data").length,
      failed: outcomes.filter((outcome) => outcome === "failed").length,
      suppressed: outcomes.filter((outcome) => outcome === "suppressed").length,
    });
  } catch (error) { return apiErrorResponse(error); }
}

async function processOne(supabase: ReturnType<typeof createAdminClient>, lead: Lead, client: Client): Promise<Outcome> {
  try {
    const emailDomain = lead.email.slice(lead.email.lastIndexOf("@") + 1).toLowerCase();
    const values = [...new Set([lead.email.toLowerCase(), emailDomain, lead.company_domain?.toLowerCase()].filter((value): value is string => Boolean(value)))];
    const { data: currentSuppression, error: currentSuppressionError } = await supabase.from("suppression_list").select("type,value").in("value", values);
    if (currentSuppressionError) throw new Error(`DNC check failed; no research was started: ${currentSuppressionError.message}`);
    const isBlocked = (currentSuppression ?? []).some((entry) => entry.type === "email" && entry.value === lead.email.toLowerCase() || entry.type === "domain" && (entry.value === emailDomain || entry.value === lead.company_domain?.toLowerCase()));
    if (isBlocked) {
      const { error } = await supabase.from("leads").update({ status: "rejected", rejection_reason: "Blocked by the global Do-Not-Contact list." }).eq("id", lead.id).eq("client_id", lead.client_id);
      if (error) throw new Error(error.message);
      return "suppressed";
    }
    const { data: claimedLead, error: statusError } = await supabase
      .from("leads")
      .update({ status: "researching", rejection_reason: null, updated_at: new Date().toISOString() })
      .eq("id", lead.id)
      .eq("client_id", lead.client_id)
      .in("status", ["pending", "insufficient_data", "failed"])
      .select("id")
      .maybeSingle();
    if (statusError) throw new Error(statusError.message);
    if (!claimedLead) return "ready_for_review";

    const research = await researchLead(lead, client);
    if (!research.has_sufficient_data) {
      const reason = research.insufficient_reason || "Insufficient verified public data";
      const { error } = await supabase.from("leads").update({
        status: "insufficient_data", research_summary: research, source_urls: research.source_urls,
        confidence_score: research.confidence_score, rejection_reason: reason,
      }).eq("id", lead.id).eq("client_id", lead.client_id);
      if (error) throw new Error(error.message);
      return "insufficient_data";
    }

    const draft = await generateColdEmail(lead, client, research);
    const enrichedSummary = {
      ...research,
      sequence_extras: {
        touch3_body: draft.touch3_body || "",
        touch4_body: draft.touch4_body || "",
        email_angle: draft.email_angle,
        deliverability_score: draft.deliverability_score,
        critic_score: draft.critic_score,
        critic_feedback: draft.critic_feedback,
      },
      campaign_tracking: {
        ...(draft.email_angle ? { email_angle: draft.email_angle } : {}),
      },
    };
    const { error } = await supabase.from("leads").update({
      status: "ready_for_review", research_summary: enrichedSummary, source_urls: research.source_urls,
      confidence_score: research.confidence_score, generated_subject: draft.subject,
      generated_email: draft.body, follow_up_body: draft.follow_up_body, word_count: draft.word_count, rejection_reason: null,
    }).eq("id", lead.id).eq("client_id", lead.client_id);
    if (error) throw new Error(error.message);
    return "ready_for_review";
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 1_000) : "Unexpected lead processing error.";
    const { error: updateError } = await supabase.from("leads").update({ status: "failed", rejection_reason: reason }).eq("id", lead.id).eq("client_id", lead.client_id);
    if (updateError) console.error(`Could not mark lead ${lead.id} as failed: ${updateError.message}`);
    return "failed";
  }
}

