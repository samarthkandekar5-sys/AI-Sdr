"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCheck, Inbox, LoaderCircle, Mail, RefreshCw, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { Client, Lead } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";

type ReplyInfo = {
  replied_at?: string;
  sentiment?: string;
  snippet?: string;
  full_text?: string;
  subject?: string;
  suggested_reply?: string;
  from_account?: string;
  forwarded_to?: string;
  replied_back_at?: string;
  replied_back_body?: string;
  replied_back_from?: string;
};

type SentimentFilter = "all" | "positive" | "objection" | "neutral" | "ooo";

function getReplyInfo(lead: Lead): ReplyInfo | null {
  const summary = lead.research_summary;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const info = (summary as Record<string, unknown>).reply_info;
  return info && typeof info === "object" && !Array.isArray(info) ? (info as ReplyInfo) : null;
}

function sentimentBadge(sentiment?: string) {
  if (sentiment === "positive") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (sentiment === "objection") return "border-amber-200 bg-amber-50 text-amber-700";
  if (sentiment === "ooo") return "border-sky-200 bg-sky-50 text-sky-700";
  if (sentiment === "unsubscribe") return "border-rose-200 bg-rose-50 text-rose-700";
  return "border-zinc-200 bg-zinc-50 text-zinc-700";
}

function leadName(lead: Lead) {
  return [lead.first_name, lead.last_name].filter(Boolean).join(" ") || lead.email;
}

export function RepliesInboxSection({ client }: { client: Client }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [filter, setFilter] = useState<SentimentFilter>("all");
  const [selectedId, setSelectedId] = useState<string>("");
  const [composerMap, setComposerMap] = useState<Record<string, string>>({});

  const loadLeads = useCallback(async () => {
    try {
      const response = await fetch(`/api/leads?client_id=${encodeURIComponent(client.id)}`, { cache: "no-store" });
      const result = await readApiResponse<{ leads: Lead[] }>(response);
      setLeads(result.leads);
    } catch {
      // ignore transient refresh failure
    } finally {
      setLoading(false);
    }
  }, [client.id]);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const response = await fetch(`/api/leads?client_id=${encodeURIComponent(client.id)}`, { cache: "no-store" });
        const result = await readApiResponse<{ leads: Lead[] }>(response);
        if (active) setLeads(result.leads);
      } catch {
        // ignore initial error
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    const timer = window.setInterval(() => { void loadLeads(); }, 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [client.id, loadLeads]);

  const repliedLeads = useMemo(() => {
    return leads
      .filter((lead) => {
        const info = getReplyInfo(lead);
        return Boolean(info && info.sentiment !== "bounce");
      })
      .sort((a, b) => {
        const aTime = new Date(getReplyInfo(a)?.replied_at ?? a.updated_at).getTime();
        const bTime = new Date(getReplyInfo(b)?.replied_at ?? b.updated_at).getTime();
        return bTime - aTime;
      });
  }, [leads]);

  const visibleReplies = useMemo(() => {
    if (filter === "all") return repliedLeads;
    return repliedLeads.filter((lead) => getReplyInfo(lead)?.sentiment === filter);
  }, [repliedLeads, filter]);

  const activeLead = useMemo(
    () => visibleReplies.find((l) => l.id === selectedId) ?? visibleReplies[0] ?? null,
    [visibleReplies, selectedId],
  );
  const activeReply = activeLead ? getReplyInfo(activeLead) : null;
  const composerValue = activeLead
    ? (composerMap[activeLead.id] ?? activeReply?.suggested_reply ?? "")
    : "";

  const forwardEmail = client.campaign_config?.reply_forward_email?.trim() || "contact@samarthkandekar.me";

  async function syncReplies() {
    setSyncing(true);
    try {
      const response = await fetch(`/api/clients/${client.id}/check-replies`, { method: "POST" });
      const result = await readApiResponse<{ summary: { checked_accounts: number; replies_detected: number; replies_forwarded?: number; bounces_detected: number; errors: string[] } }>(response);
      await loadLeads();
      const s = result.summary;
      const fwd = s.replies_forwarded ? `, ${s.replies_forwarded} forwarded` : "";
      if (s.errors.length) toast.warning(`Checked ${s.checked_accounts} inbox(es): ${s.replies_detected} replies${fwd}. Warning: ${s.errors[0]}`);
      else toast.success(`Synced ${s.checked_accounts} inbox(es): ${s.replies_detected} new replies${fwd}, ${s.bounces_detected} bounces.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sync IMAP replies.");
    } finally {
      setSyncing(false);
    }
  }

  async function sendThreadReply() {
    if (!activeLead) return;
    const text = composerValue.trim();
    if (!text) {
      toast.error("Write a reply message before sending.");
      return;
    }
    setSending(true);
    try {
      const response = await fetch(`/api/leads/${activeLead.id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, subject: activeReply?.subject }),
      });
      const result = await readApiResponse<{ lead: Lead; message: string }>(response);
      setLeads((prev) => prev.map((l) => (l.id === result.lead.id ? result.lead : l)));
      setComposerMap((prev) => ({ ...prev, [activeLead.id]: "" }));
      toast.success(result.message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send reply.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="rounded-xl border-zinc-200/80 bg-white py-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700">
              <Inbox className="size-5" />
            </span>
            <div>
              <CardTitle className="text-sm font-semibold tracking-tight">Unified Replies Unibox</CardTitle>
              <CardDescription className="mt-0.5 text-xs text-zinc-500">
                Two-way thread replies across connected inboxes · Auto-forwarding active to <strong>{forwardEmail}</strong>
              </CardDescription>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={syncing} onClick={() => void syncReplies()} className="h-8 gap-1.5 text-xs">
            {syncing ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            Sync IMAP Replies
          </Button>
        </CardHeader>

        <CardContent className="p-4">
          <div className="mb-4 flex flex-wrap gap-1.5">
            {([
              ["all", `All (${repliedLeads.length})`],
              ["positive", `Positive (${repliedLeads.filter((l) => getReplyInfo(l)?.sentiment === "positive").length})`],
              ["objection", `Objection (${repliedLeads.filter((l) => getReplyInfo(l)?.sentiment === "objection").length})`],
              ["neutral", `Neutral (${repliedLeads.filter((l) => getReplyInfo(l)?.sentiment === "neutral").length})`],
              ["ooo", `OOO (${repliedLeads.filter((l) => getReplyInfo(l)?.sentiment === "ooo").length})`],
            ] as Array<[SentimentFilter, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  filter === key ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
              <LoaderCircle className="size-4 animate-spin" />Loading replies…
            </div>
          ) : !visibleReplies.length ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 px-6 py-14 text-center">
              <Mail className="mb-2.5 size-6 text-zinc-400" />
              <p className="text-sm font-medium text-zinc-800">No replies in this view yet</p>
              <p className="mt-1 max-w-md text-xs text-zinc-500">
                As soon as any prospect replies, IMAP sync marks it here, stops follow-ups automatically, forwards it to <strong>{forwardEmail}</strong>, and lets you reply in-thread.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="max-h-[540px] space-y-2 overflow-y-auto pr-1 lg:col-span-5">
                {visibleReplies.map((lead) => {
                  const info = getReplyInfo(lead);
                  const selected = activeLead?.id === lead.id;
                  return (
                    <button
                      key={lead.id}
                      type="button"
                      onClick={() => setSelectedId(lead.id)}
                      className={`w-full rounded-xl border p-3.5 text-left transition-all ${
                        selected
                          ? "border-zinc-900 bg-zinc-900/[0.03] ring-1 ring-zinc-900/10"
                          : "border-zinc-200 bg-white hover:border-zinc-300"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-zinc-900">{leadName(lead)}</p>
                          <p className="truncate text-[11px] text-zinc-500">{lead.company_name || lead.email}</p>
                        </div>
                        <Badge variant="outline" className={`shrink-0 text-[10px] capitalize ${sentimentBadge(info?.sentiment)}`}>
                          {info?.sentiment ?? "replied"}
                        </Badge>
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-600">{info?.snippet || "Reply detected."}</p>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-400">
                        <span className="truncate">Inbox: {info?.from_account ?? "—"}</span>
                        {info?.replied_back_at && (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCheck className="size-3" />Replied back
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {activeLead && activeReply && (
                <div className="flex flex-col gap-4 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 lg:col-span-7">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200 pb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-900">{leadName(activeLead)}</h3>
                      <p className="text-xs text-zinc-500">
                        {activeLead.email} · {activeLead.job_title ? `${activeLead.job_title} at ` : ""}{activeLead.company_name || activeLead.company_domain || ""}
                      </p>
                      <p className="mt-1 font-mono text-[10px] text-zinc-500">
                        Thread Inbox: <strong>{activeReply.from_account ?? "Primary"}</strong>
                        {activeReply.forwarded_to ? ` · Forwarded to ${activeReply.forwarded_to}` : ""}
                      </p>
                    </div>
                    <Badge variant="outline" className={`capitalize ${sentimentBadge(activeReply.sentiment)}`}>
                      {activeReply.sentiment ?? "replied"}
                    </Badge>
                  </div>

                  <div className="space-y-3">
                    {activeLead.generated_email && (
                      <div className="rounded-lg border border-zinc-200 bg-white p-3 text-xs">
                        <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                          Your Original Outreach · {activeLead.generated_subject}
                        </p>
                        <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-600">{activeLead.generated_email}</p>
                      </div>
                    )}

                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs">
                      <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-800">
                        Prospect Reply {activeReply.replied_at ? `· ${new Date(activeReply.replied_at).toLocaleString()}` : ""}
                      </p>
                      <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-900">
                        {activeReply.full_text || activeReply.snippet}
                      </p>
                    </div>

                    {activeReply.replied_back_body && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3 text-xs">
                        <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-blue-800">
                          You Replied From {activeReply.replied_back_from} · {activeReply.replied_back_at ? new Date(activeReply.replied_back_at).toLocaleString() : ""}
                        </p>
                        <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-zinc-800">{activeReply.replied_back_body}</p>
                      </div>
                    )}
                  </div>

                  <div className="mt-auto space-y-2 border-t border-zinc-200 pt-3">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-700">
                        <Sparkles className="size-3.5 text-indigo-600" />
                        Reply directly in original thread
                      </span>
                      {activeReply.suggested_reply && (
                        <button
                          type="button"
                          onClick={() => setComposerMap((prev) => ({ ...prev, [activeLead.id]: activeReply.suggested_reply ?? "" }))}
                          className="text-[11px] font-medium text-indigo-600 hover:underline"
                        >
                          Use AI suggested reply
                        </button>
                      )}
                    </div>
                    <Textarea
                      rows={4}
                      value={composerValue}
                      onChange={(e) => setComposerMap((prev) => ({ ...prev, [activeLead.id]: e.target.value }))}
                      placeholder={`Write your reply to ${leadName(activeLead)}…`}
                      className="bg-white text-xs leading-relaxed"
                    />
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        disabled={sending || !composerValue.trim()}
                        onClick={() => void sendThreadReply()}
                        className="h-8 gap-1.5 bg-[#111318] px-4 text-xs font-semibold text-white hover:bg-zinc-800"
                      >
                        {sending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                        Send Reply ({activeReply.from_account ?? "Sender"})
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
