import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { checkDomainHealth } from "@/lib/email/deliverability";
import type { Lead } from "@/lib/supabase/types";

type Context = { params: Promise<{ clientId: string }> };

function safeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function getReplyInfo(lead: Lead): { sentiment?: string; snippet?: string; replied_at?: string } | null {
  const summary = lead.research_summary;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const info = (summary as Record<string, unknown>).reply_info;
  return info && typeof info === "object" && !Array.isArray(info) ? (info as { sentiment?: string; snippet?: string; replied_at?: string }) : null;
}

export async function GET(request: Request, context: Context) {
  const { clientId } = await context.params;
  if (!z.string().uuid().safeParse(clientId).success) {
    return NextResponse.json({ error: "Invalid portal ID." }, { status: 400 });
  }
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!token) return NextResponse.json({ error: "Portal token is required." }, { status: 401 });

  try {
    const admin = createAdminClient();
    const { data: client, error } = await admin.from("clients").select("*").eq("id", clientId).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!client) return NextResponse.json({ error: "Workspace not found." }, { status: 404 });

    const expectedToken = client.campaign_config?.portal_token ?? "";
    if (!expectedToken || !safeMatch(token, expectedToken)) {
      return NextResponse.json({ error: "Invalid or expired portal link." }, { status: 403 });
    }

    const { data: leadsData, error: leadsError } = await admin
      .from("leads")
      .select("id,first_name,last_name,company_name,job_title,status,confidence_score,sent_at,follow_up_sent_at,research_summary,created_at")
      .eq("client_id", clientId)
      .order("created_at", { ascending: false })
      .limit(500);
    if (leadsError) return NextResponse.json({ error: leadsError.message }, { status: 500 });

    const leads = (leadsData ?? []) as Lead[];
    const researchedCount = leads.filter((l) => !["pending", "researching", "processing"].includes(l.status)).length;
    const queuedCount = leads.filter((l) => l.status === "approved").length;
    const sentCount = leads.filter((l) => l.status === "sent" || Boolean(l.sent_at)).length;
    const repliedLeads = leads.filter((l) => Boolean(getReplyInfo(l)));
    const positiveReplies = repliedLeads.filter((l) => getReplyInfo(l)?.sentiment === "positive").length;

    const accounts = client.sending_config?.accounts ?? [];
    const domains = [...new Set(accounts.map((a) => a.email.split("@")[1]?.toLowerCase()).filter((d): d is string => Boolean(d)))];
    const domainHealth = await Promise.all(domains.slice(0, 5).map((d) => checkDomainHealth(d)));

    const recentActivity = leads.slice(0, 20).map((lead) => {
      const reply = getReplyInfo(lead);
      return {
        id: lead.id,
        prospect: [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Prospect",
        company: lead.company_name || "—",
        role: lead.job_title || "—",
        confidence: lead.confidence_score,
        status: reply ? `replied_${reply.sentiment ?? "neutral"}` : lead.status,
        sent_at: lead.sent_at,
        reply_snippet: reply?.sentiment && reply.sentiment !== "bounce" ? reply.snippet : undefined,
      };
    });

    return NextResponse.json({
      client: {
        name: client.name,
        company_name: client.company_name,
        sender_name: client.sender_name,
        is_active: Boolean(client.campaign_config?.is_active),
        timezone: client.campaign_config?.timezone ?? "America/New_York",
        daily_limit: client.campaign_config?.daily_limit ?? 100,
        connected_inboxes: accounts.length,
      },
      metrics: {
        total_leads: leads.length,
        researched: researchedCount,
        queued: queuedCount,
        sent: sentCount,
        replies: repliedLeads.filter((l) => getReplyInfo(l)?.sentiment !== "bounce").length,
        positive_replies: positiveReplies,
      },
      domain_health: domainHealth,
      recent_activity: recentActivity,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
