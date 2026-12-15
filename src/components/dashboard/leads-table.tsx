"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, CheckCircle2, Download, LoaderCircle, RefreshCw, Search, Sparkles, Square, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { readApiResponse } from "@/lib/api-response";
import type { Lead } from "@/lib/supabase/types";
import type { ResearchStep } from "@/lib/schemas/sdr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApprovalStudioDialog } from "@/components/dashboard/ApprovalStudioDialog";

const filters = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "ready_for_review", label: "Ready to Review" },
  { value: "approved", label: "Approved" },
  { value: "sent", label: "Sent" },
  { value: "replied", label: "Replies" },
  { value: "attention", label: "Needs Attention" },
] as const;

type Filter = (typeof filters)[number]["value"];
type ReplyInfo = { sentiment?: string; snippet?: string; suggested_reply?: string; replied_at?: string };
type ResearchProof = {
  verified_facts?: unknown;
  source_urls?: unknown;
  personalization_hook?: unknown;
  pain_angle?: unknown;
  insufficient_reason?: unknown;
  research_steps?: unknown;
  detected_tech_stack?: unknown;
  recent_signals?: unknown;
  sequence_extras?: {
    touch3_body?: string;
    touch4_body?: string;
    email_angle?: string;
    deliverability_score?: number;
    critic_score?: number;
    critic_feedback?: string;
  };
  campaign_tracking?: { email_angle?: string; touch3_sent_at?: string; touch4_sent_at?: string };
  reply_info?: ReplyInfo;
};

const statusStyles: Record<string, string> = {
  pending: "border-zinc-200 bg-zinc-50 text-zinc-600",
  processing: "border-sky-200 bg-sky-50 text-sky-700",
  researching: "border-sky-200 bg-sky-50 text-sky-700",
  researched: "border-blue-200 bg-blue-50 text-blue-700",
  ready_for_review: "border-blue-200 bg-blue-50 text-blue-700",
  insufficient_data: "border-amber-200 bg-amber-50 text-amber-700",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-700",
  rejected: "border-rose-200 bg-rose-50 text-rose-700",
  sent: "border-violet-200 bg-violet-50 text-violet-700",
  failed: "border-rose-200 bg-rose-50 text-rose-700",
};

const AVATAR_TONES = [
  "bg-zinc-900 text-white",
  "bg-blue-600 text-white",
  "bg-emerald-700 text-white",
  "bg-amber-600 text-white",
  "bg-violet-700 text-white",
];

function leadName(lead: Lead) {
  return [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unnamed lead";
}

function leadInitials(lead: Lead) {
  const f = lead.first_name?.[0] ?? lead.email[0] ?? "L";
  const l = lead.last_name?.[0] ?? "";
  return `${f}${l}`.toUpperCase();
}

function avatarTone(lead: Lead) {
  return AVATAR_TONES[(lead.email.charCodeAt(0) + lead.email.length) % AVATAR_TONES.length];
}

function toResearchProof(value: Lead["research_summary"]): ResearchProof | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ResearchProof) : null;
}

function getReplyInfo(lead: Lead): ReplyInfo | null {
  const proof = toResearchProof(lead.research_summary);
  const info = proof?.reply_info;
  return info && typeof info === "object" && !Array.isArray(info) ? info : null;
}

function touchProgress(lead: Lead): number {
  const proof = toResearchProof(lead.research_summary);
  let count = 0;
  if (lead.sent_at) count += 1;
  if (lead.follow_up_sent_at) count += 1;
  if (proof?.campaign_tracking?.touch3_sent_at) count += 1;
  if (proof?.campaign_tracking?.touch4_sent_at) count += 1;
  return count;
}

function displayStatus(lead: Lead) {
  const reply = getReplyInfo(lead);
  if (reply?.sentiment) {
    if (reply.sentiment === "positive") return "Replied · Positive";
    if (reply.sentiment === "objection") return "Replied · Objection";
    if (reply.sentiment === "ooo") return "Out of Office";
    if (reply.sentiment === "unsubscribe") return "Unsubscribed";
    if (reply.sentiment === "bounce") return "Bounced";
    return "Replied";
  }
  if (lead.status === "researched" || lead.status === "ready_for_review") return "Ready to Review";
  if (lead.status === "researching") return "Researching…";
  return lead.status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function statusBadgeClass(lead: Lead) {
  const reply = getReplyInfo(lead);
  if (reply?.sentiment === "positive") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (reply?.sentiment === "objection") return "border-amber-200 bg-amber-50 text-amber-700";
  if (reply?.sentiment === "ooo") return "border-sky-200 bg-sky-50 text-sky-700";
  if (reply?.sentiment === "bounce" || reply?.sentiment === "unsubscribe") return "border-rose-200 bg-rose-50 text-rose-700";
  if (reply?.sentiment) return "border-blue-200 bg-blue-50 text-blue-700";
  return statusStyles[lead.status] ?? "border-zinc-200 bg-zinc-50 text-zinc-600";
}

function matchesFilter(lead: Lead, filter: Filter) {
  if (filter === "all") return true;
  if (filter === "ready_for_review") return lead.status === "researched" || lead.status === "ready_for_review";
  if (filter === "replied") {
    const reply = getReplyInfo(lead);
    return Boolean(reply && reply.sentiment !== "bounce");
  }
  if (filter === "attention") {
    const reply = getReplyInfo(lead);
    if (reply && reply.sentiment !== "bounce") return false;
    return lead.status === "insufficient_data" || lead.status === "failed" || lead.status === "rejected";
  }
  return lead.status === filter;
}

function stopRowClick(event: MouseEvent) { event.stopPropagation(); }
function handleRowKey(event: KeyboardEvent<HTMLTableRowElement>, open: () => void) {
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
}

type Props = { clientId: string; refreshToken: number };

export function LeadsTable({ clientId, refreshToken }: Props) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [realtime, setRealtime] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [previewLead, setPreviewLead] = useState<Lead | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalLeadId, setApprovalLeadId] = useState<string | null>(null);
  const stopResearchRef = useRef(false);
  const batchRunningRef = useRef(batchRunning);

  useEffect(() => { batchRunningRef.current = batchRunning; }, [batchRunning]);
  useEffect(() => () => { stopResearchRef.current = true; }, []);

  const loadLeads = useCallback(async () => {
    if (!clientId) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/leads?client_id=${encodeURIComponent(clientId)}`, { cache: "no-store" });
      const result = await readApiResponse<{ leads: Lead[] }>(response);
      setLeads(result.leads);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load leads.");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    let active = true;
    async function fetchInitial() {
      if (!clientId) return;
      try {
        const response = await fetch(`/api/leads?client_id=${encodeURIComponent(clientId)}`, { cache: "no-store" });
        const result = await readApiResponse<{ leads: Lead[] }>(response);
        if (active) { setLeads(result.leads); setError(""); }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load leads.");
      }
    }
    void fetchInitial();
    return () => { active = false; };
  }, [clientId, refreshToken]);

  useEffect(() => {
    if (!clientId) return;
    let active = true;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | undefined;
    let supabase: ReturnType<typeof createClient> | undefined;

    async function refreshQuietly() {
      if (batchRunningRef.current) return;
      try {
        const response = await fetch(`/api/leads?client_id=${encodeURIComponent(clientId)}`, { cache: "no-store" });
        const result = await readApiResponse<{ leads: Lead[] }>(response);
        if (active) setLeads(result.leads);
      } catch {
        // silent fallback for background sync
      }
    }

    try {
      supabase = createClient();
      channel = supabase
        .channel(`leads-${clientId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "leads", filter: `client_id=eq.${clientId}` }, () => { void loadLeads(); })
        .subscribe((status) => setRealtime(status === "SUBSCRIBED"));
    } catch {
      // ignore realtime fallback
    }

    const intervalId = window.setInterval(() => {
      void refreshQuietly();
    }, 15_000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      if (supabase && channel) void supabase.removeChannel(channel);
    };
  }, [clientId, loadLeads]);

  const pendingCount = leads.filter((lead) => lead.status === "pending").length;
  const stuckIds = leads.filter((lead) => lead.status === "researching").map((lead) => lead.id);
  const approvedCount = leads.filter((lead) => lead.status === "approved").length;
  const sentCount = leads.filter((lead) => lead.status === "sent").length;
  const repliesCount = leads.filter((lead) => { const r = getReplyInfo(lead); return Boolean(r && r.sentiment !== "bounce"); }).length;
  const rerunIds = leads.filter((lead) => lead.status === "insufficient_data" || lead.status === "failed").map((lead) => lead.id).slice(0, 100);
  const reviewQueue = leads.filter((lead) => lead.status === "ready_for_review" || lead.status === "researched");
  const highScoreQueue = leads.filter((lead) => lead.status === "ready_for_review" && (lead.confidence_score ?? 0) >= 8);

  const visibleLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leads.filter((lead) => {
      if (!matchesFilter(lead, filter)) return false;
      if (!q) return true;
      return (
        lead.email.toLowerCase().includes(q) ||
        leadName(lead).toLowerCase().includes(q) ||
        (lead.company_name ?? "").toLowerCase().includes(q) ||
        (lead.company_domain ?? "").toLowerCase().includes(q)
      );
    });
  }, [leads, filter, searchQuery]);

  async function runResearch(leadIds?: string[]) {
    const targetIds = leadIds ?? leads.filter((lead) => lead.status === "pending").map((lead) => lead.id);
    if (!targetIds.length) return;

    stopResearchRef.current = false;
    const isSingle = Boolean(leadIds && leadIds.length === 1);
    if (isSingle) setActiveLeadId(leadIds![0]);
    else {
      setBatchRunning(true);
      setBatchProgress({ done: 0, total: targetIds.length });
    }

    const CHUNK_SIZE = isSingle ? 1 : 3;
    let totalReady = 0;
    let totalInsufficient = 0;
    let totalFailed = 0;

    try {
      for (let offset = 0; offset < targetIds.length; offset += CHUNK_SIZE) {
        if (stopResearchRef.current) {
          toast.info("Batch research paused. Remaining leads stay pending.");
          break;
        }
        const chunk = targetIds.slice(offset, offset + CHUNK_SIZE);
        try {
          const response = await fetch("/api/leads/process", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ client_id: clientId, lead_ids: chunk }),
          });
          const result = await readApiResponse<{ processed: number; ready_for_review: number; insufficient_data: number; failed: number }>(response);
          totalReady += result.ready_for_review;
          totalInsufficient += result.insufficient_data;
          totalFailed += result.failed;
        } catch {
          totalFailed += chunk.length;
        }
        if (!isSingle) setBatchProgress({ done: Math.min(offset + chunk.length, targetIds.length), total: targetIds.length });
        await loadLeads();
      }
      if (!stopResearchRef.current) {
        toast.success(`Research complete: ${totalReady} ready to review, ${totalInsufficient} insufficient, ${totalFailed} failed.`);
      }
    } finally {
      setBatchRunning(false);
      setBatchProgress(null);
      setActiveLeadId(null);
    }
  }

  async function quickApprove(lead: Lead) {
    setApprovingId(lead.id);
    try {
      const response = await fetch(`/api/leads/${lead.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: lead.generated_subject, body: lead.generated_email, follow_up_body: lead.follow_up_body }),
      });
      const result = await readApiResponse<{ lead: Lead; warning?: string }>(response);
      setLeads((current) => current.map((item) => (item.id === result.lead.id ? result.lead : item)));
      if (result.warning) toast.warning(result.warning);
      else toast.success("Lead approved & queued.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not approve lead.");
    } finally {
      setApprovingId(null);
    }
  }

  async function deleteLead(lead: Lead) {
    if (!window.confirm(`Remove ${lead.email} from this client workspace?`)) return;
    setDeletingId(lead.id);
    try {
      const response = await fetch(`/api/leads/${lead.id}`, { method: "DELETE" });
      await readApiResponse<{ deleted: boolean }>(response);
      setLeads((current) => current.filter((item) => item.id !== lead.id));
      toast.success(`Removed ${lead.email}.`);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not delete lead.");
    } finally {
      setDeletingId(null);
    }
  }

  function exportApproved() {
    const approved = leads.filter((lead) => lead.status === "approved");
    if (!approved.length) { toast.error("No approved leads to export."); return; }
    const headers = ["email", "first_name", "last_name", "company_name", "subject", "body", "follow_up_body", "source_urls"];
    const escape = (value: string) => `"${value.replaceAll('"', '""')}"`;
    const csv = [
      headers.join(","),
      ...approved.map((lead) =>
        [lead.email, lead.first_name ?? "", lead.last_name ?? "", lead.company_name ?? "", lead.generated_subject ?? "", lead.generated_email ?? "", lead.follow_up_body ?? "", (lead.source_urls ?? []).join("; ")]
          .map(escape)
          .join(","),
      ),
    ].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "approved-leads.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    toast.success(`Exported ${approved.length} approved leads.`);
  }

  async function bulkApproveHighScore() {
    if (!highScoreQueue.length || !window.confirm(`Approve and queue ${highScoreQueue.length} leads with confidence score 8+?`)) return;
    setBulkApproving(true);
    let succeeded = 0;
    let warnings = 0;
    let failed = 0;
    for (let index = 0; index < highScoreQueue.length; index += 1) {
      const lead = highScoreQueue[index];
      try {
        const response = await fetch(`/api/leads/${lead.id}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subject: lead.generated_subject, body: lead.generated_email, follow_up_body: lead.follow_up_body }),
        });
        const result = await readApiResponse<{ lead: Lead; warning?: string }>(response);
        setLeads((current) => current.map((item) => (item.id === result.lead.id ? result.lead : item)));
        succeeded += 1;
        if (result.warning) warnings += 1;
      } catch {
        failed += 1;
      }
      if (index < highScoreQueue.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 400));
    }
    if (failed) toast.error(`Bulk approval finished: ${succeeded} saved, ${warnings} warnings, ${failed} failed.`);
    else if (warnings) toast.warning(`${succeeded} approved; ${warnings} had queue warnings.`);
    else toast.success(`${succeeded} leads approved and queued.`);
    setBulkApproving(false);
  }

  const totalForBar = Math.max(leads.length, 1);

  return (
    <div className="space-y-4">
      {/* Studio Metric Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <button type="button" onClick={() => setFilter("all")} className={`group rounded-xl border bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-zinc-300 ${filter === "all" ? "border-zinc-900 ring-1 ring-zinc-900/10" : "border-zinc-200/80"}`}>
          <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">Total Leads</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-900">{leads.length}</p>
        </button>
        <button type="button" onClick={() => setFilter("ready_for_review")} className={`group rounded-xl border bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-blue-300 ${filter === "ready_for_review" ? "border-blue-600 ring-1 ring-blue-600/15" : "border-zinc-200/80"}`}>
          <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500"><span className="size-1.5 rounded-full bg-blue-500" />Ready</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-blue-600">{reviewQueue.length}</p>
        </button>
        <button type="button" onClick={() => setFilter("approved")} className={`group rounded-xl border bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-emerald-300 ${filter === "approved" ? "border-emerald-600 ring-1 ring-emerald-600/15" : "border-zinc-200/80"}`}>
          <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500"><span className="size-1.5 rounded-full bg-emerald-500" />Queued</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-emerald-600">{approvedCount}</p>
        </button>
        <button type="button" onClick={() => setFilter("sent")} className={`group rounded-xl border bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-violet-300 ${filter === "sent" ? "border-violet-600 ring-1 ring-violet-600/15" : "border-zinc-200/80"}`}>
          <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500"><span className="size-1.5 rounded-full bg-violet-500" />Sent</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-violet-600">{sentCount}</p>
        </button>
        <button type="button" onClick={() => setFilter("replied")} className={`col-span-2 rounded-xl border bg-white p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.02)] transition-all hover:border-emerald-300 sm:col-span-1 ${filter === "replied" ? "border-emerald-600 ring-1 ring-emerald-600/15" : "border-zinc-200/80"}`}>
          <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500"><span className="size-1.5 rounded-full bg-emerald-500" />Replies</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-900">{repliesCount}</p>
        </button>
      </div>

      {/* Segmented Pipeline Momentum Bar */}
      {leads.length > 0 && (
        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/70" title="Pipeline Distribution">
          <div style={{ width: `${(repliesCount / totalForBar) * 100}%` }} className="bg-emerald-500 transition-all duration-500" />
          <div style={{ width: `${(sentCount / totalForBar) * 100}%` }} className="bg-violet-500 transition-all duration-500" />
          <div style={{ width: `${(approvedCount / totalForBar) * 100}%` }} className="bg-emerald-300 transition-all duration-500" />
          <div style={{ width: `${(reviewQueue.length / totalForBar) * 100}%` }} className="bg-blue-500 transition-all duration-500" />
        </div>
      )}

      {/* Pipeline Table Card */}
      <Card className="gap-0 overflow-hidden rounded-xl border-zinc-200/80 bg-white py-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <CardHeader className="gap-3 border-b border-zinc-100 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-zinc-400" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search prospect, email, company…"
                className="h-9 border-zinc-200 bg-zinc-50/70 pl-8 text-xs focus-visible:bg-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 hidden items-center gap-1.5 font-mono text-[10px] text-zinc-400 sm:flex">
                <span className={`size-1.5 rounded-full ${realtime ? "bg-emerald-500" : "bg-zinc-300"}`} />
                {realtime ? "SYNCED" : "LIVE"}
              </span>
              <Button variant="ghost" size="icon-sm" aria-label="Refresh leads" onClick={() => void loadLeads()}>
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              </Button>

              {approvedCount > 0 && (
                <Button variant="outline" size="sm" onClick={exportApproved} className="h-8 gap-1.5 text-xs">
                  <Download className="size-3.5" />Export CSV
                </Button>
              )}

              {!batchRunning && stuckIds.length > 0 && (
                <Button variant="outline" size="sm" onClick={() => void runResearch(stuckIds)} className="h-8 gap-1.5 border-amber-300 bg-amber-50 text-xs text-amber-800 hover:bg-amber-100">
                  <RefreshCw className="size-3.5" />Recover Stuck ({stuckIds.length})
                </Button>
              )}

              {rerunIds.length > 0 && (
                <Button variant="outline" size="sm" disabled={batchRunning} onClick={() => void runResearch(rerunIds)} className="h-8 gap-1.5 text-xs">
                  <RefreshCw className="size-3.5" />Retry ({rerunIds.length})
                </Button>
              )}

              {highScoreQueue.length > 0 && (
                <Button variant="outline" size="sm" disabled={bulkApproving} onClick={() => void bulkApproveHighScore()} className="h-8 gap-1.5 text-xs">
                  {bulkApproving ? <LoaderCircle className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5 text-emerald-600" />}
                  Approve 8+ ({highScoreQueue.length})
                </Button>
              )}

              {reviewQueue.length > 0 && (
                <Button
                  size="sm"
                  variant={pendingCount > 0 ? "outline" : "default"}
                  onClick={() => { setApprovalLeadId(reviewQueue[0]?.id ?? null); setApprovalOpen(true); }}
                  className={`h-8 gap-1.5 text-xs font-medium ${pendingCount === 0 ? "bg-[#111318] text-white hover:bg-zinc-800" : ""}`}
                >
                  <Sparkles className="size-3.5" />Review Queue ({reviewQueue.length})
                </Button>
              )}

              {pendingCount > 0 && (
                <div className="inline-flex items-center gap-1.5">
                  <Button size="sm" disabled={batchRunning} onClick={() => void runResearch()} className="h-8 gap-1.5 bg-[#111318] text-xs font-medium text-white hover:bg-zinc-800">
                    {batchRunning ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                    {batchRunning && batchProgress ? `Researching ${batchProgress.done}/${batchProgress.total}…` : batchRunning ? "Researching…" : `Run AI Research (${pendingCount})`}
                  </Button>
                  {batchRunning && (
                    <Button size="sm" variant="outline" onClick={() => { stopResearchRef.current = true; }} className="h-8 gap-1 text-xs text-rose-600 hover:bg-rose-50">
                      <Square className="size-3 fill-current" />Stop
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
            {filters.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setFilter(item.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  filter === item.value
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="px-0 py-0">
          {error ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-rose-700">Couldn’t load leads</p>
              <p className="mt-1 text-xs text-zinc-500">{error}</p>
              <Button variant="outline" size="sm" className="mt-4" onClick={() => void loadLeads()}>Try again</Button>
            </div>
          ) : loading && !leads.length ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
              <LoaderCircle className="size-4 animate-spin" />Loading prospects…
            </div>
          ) : !visibleLeads.length ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <span className="mb-3 flex size-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-500">
                <Users className="size-5" />
              </span>
              <p className="text-sm font-medium text-zinc-800">
                {leads.length ? "No matching prospects" : "Drop your first lead list"}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {leads.length ? "Clear your search or switch status filter." : "Click “Add Leads” to import a CSV or quick-add a prospect."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left">
                <thead>
                  <tr className="border-b border-zinc-100 bg-zinc-50/50 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                    <th className="px-5 py-2.5">Prospect</th>
                    <th className="px-4 py-2.5">Company &amp; Stack</th>
                    <th className="px-4 py-2.5">Score</th>
                    <th className="px-4 py-2.5">Sequence</th>
                    <th className="px-5 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleLeads.map((lead) => {
                    const canPreview = !["pending", "researching", "processing"].includes(lead.status);
                    const proof = toResearchProof(lead.research_summary);
                    const techStack = Array.isArray(proof?.detected_tech_stack)
                      ? proof.detected_tech_stack.filter((t): t is string => typeof t === "string").slice(0, 2)
                      : [];
                    const touches = touchProgress(lead);
                    const openPreview = () => {
                      if (lead.status === "ready_for_review" || lead.status === "researched") {
                        setApprovalLeadId(lead.id);
                        setApprovalOpen(true);
                      } else {
                        setPreviewLead(lead);
                      }
                    };
                    return (
                      <tr
                        key={lead.id}
                        onClick={canPreview ? openPreview : undefined}
                        onKeyDown={canPreview ? (event) => handleRowKey(event, openPreview) : undefined}
                        tabIndex={canPreview ? 0 : undefined}
                        className={`group border-b border-zinc-100 last:border-0 transition-colors hover:bg-zinc-50/90 ${canPreview ? "cursor-pointer" : ""}`}
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg font-mono text-[11px] font-semibold ${avatarTone(lead)}`}>
                              {leadInitials(lead)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="truncate text-xs font-semibold text-zinc-900">{leadName(lead)}</p>
                                {lead.linkedin_url && (
                                  <a
                                    href={lead.linkedin_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={stopRowClick}
                                    aria-label={`LinkedIn profile for ${leadName(lead)}`}
                                    className="inline-flex size-4 items-center justify-center rounded text-zinc-400 hover:text-blue-600"
                                  >
                                    <LinkedInMark />
                                  </a>
                                )}
                              </div>
                              <p className="truncate text-[11px] text-zinc-500">
                                {lead.email}{lead.job_title ? ` · ${lead.job_title}` : ""}
                              </p>
                              {["failed", "insufficient_data"].includes(lead.status) && lead.rejection_reason && (
                                <p className="mt-0.5 max-w-md truncate text-[11px] text-rose-600" title={lead.rejection_reason}>
                                  {lead.rejection_reason}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-1.5">
                            <p className="text-xs font-medium text-zinc-800">{lead.company_name || "—"}</p>
                            {techStack.map((tech) => (
                              <span key={tech} className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[9px] text-zinc-600">
                                {tech}
                              </span>
                            ))}
                          </div>
                          <p className="mt-0.5 font-mono text-[10px] text-zinc-400">{lead.company_domain || ""}</p>
                        </td>
                        <td className="px-4 py-3.5">
                          {lead.confidence_score != null ? (
                            <span className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                              lead.confidence_score >= 7
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : lead.confidence_score >= 4
                                  ? "border-amber-200 bg-amber-50 text-amber-700"
                                  : "border-zinc-200 text-zinc-500"
                            }`}>
                              {lead.confidence_score}/10
                            </span>
                          ) : (
                            <span className="font-mono text-xs text-zinc-300">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-col gap-1">
                            <Badge variant="outline" className={`w-fit rounded-md text-[10px] font-medium ${statusBadgeClass(lead)}`}>
                              {displayStatus(lead)}
                            </Badge>
                            {touches > 0 && (
                              <div className="flex items-center gap-1 pl-0.5" title={`${touches} of 4 touches sent`}>
                                {[1, 2, 3, 4].map((step) => (
                                  <span
                                    key={step}
                                    className={`size-1.5 rounded-full ${step <= touches ? "bg-violet-500" : "bg-zinc-200"}`}
                                  />
                                ))}
                                <span className="ml-1 font-mono text-[9px] text-zinc-400">T{touches}/4</span>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-right" onClick={stopRowClick}>
                          <div className="inline-flex items-center gap-1">
                            {["pending", "failed", "insufficient_data"].includes(lead.status) ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={batchRunning || activeLeadId === lead.id}
                                onClick={() => void runResearch([lead.id])}
                                className="h-7 gap-1 px-2.5 text-[11px]"
                              >
                                {activeLeadId === lead.id ? <LoaderCircle className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
                                Research
                              </Button>
                            ) : canPreview ? (
                              <>
                                {(lead.status === "ready_for_review" || lead.status === "researched") && (
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={approvingId === lead.id}
                                    onClick={() => void quickApprove(lead)}
                                    title="Quick Approve & Queue"
                                    aria-label={`Approve ${lead.email}`}
                                    className="size-7 text-emerald-600 hover:bg-emerald-50 hover:text-emerald-700"
                                  >
                                    {approvingId === lead.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                                  </Button>
                                )}
                                <Button size="sm" variant="outline" onClick={openPreview} className="h-7 px-2.5 text-[11px]">
                                  Open
                                </Button>
                              </>
                            ) : (
                              <span className="font-mono text-[10px] text-zinc-400">RUNNING…</span>
                            )}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              disabled={deletingId === lead.id}
                              onClick={() => void deleteLead(lead)}
                              aria-label={`Delete ${lead.email}`}
                              className="size-7 text-zinc-400 opacity-60 transition-opacity group-hover:opacity-100 hover:bg-rose-50 hover:text-rose-600"
                            >
                              {deletingId === lead.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ResearchPreviewDialog lead={previewLead} open={Boolean(previewLead)} onOpenChange={(open) => { if (!open) setPreviewLead(null); }} />
      <ApprovalStudioDialog
        key={`${approvalOpen}-${approvalLeadId ?? "none"}`}
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        queue={reviewQueue}
        initialLeadId={approvalLeadId}
        onChanged={(updated) => setLeads((current) => current.map((item) => (item.id === updated.id ? updated : item)))}
      />
    </div>
  );
}

function ResearchPreviewDialog({ lead, open, onOpenChange }: { lead: Lead | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const research = lead ? toResearchProof(lead.research_summary) : null;
  const facts = Array.isArray(research?.verified_facts) ? research.verified_facts.filter((fact): fact is string => typeof fact === "string") : [];
  const sourceUrls = Array.isArray(research?.source_urls) ? research.source_urls.filter((url): url is string => typeof url === "string") : lead?.source_urls ?? [];
  const steps = Array.isArray(research?.research_steps) ? (research.research_steps as ResearchStep[]) : [];
  const techStack = Array.isArray(research?.detected_tech_stack) ? research.detected_tech_stack.filter((t): t is string => typeof t === "string") : [];
  const reply = research?.reply_info;
  const extras = research?.sequence_extras;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{lead ? leadName(lead) : "Lead dossier"}</DialogTitle>
          <DialogDescription>
            {lead ? `${lead.job_title || "Lead"} · ${lead.company_name || lead.company_domain || lead.email}` : "Research proof and generated sequence"}
          </DialogDescription>
        </DialogHeader>
        {lead && (
          <div className="grid gap-5 md:grid-cols-2">
            <section className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="border-zinc-200 bg-zinc-50 font-mono text-[10px] text-zinc-700">
                  Research {lead.confidence_score ?? "—"}/10
                </Badge>
                {extras?.critic_score != null && (
                  <Badge variant="outline" className="border-violet-200 bg-violet-50 font-mono text-[10px] text-violet-700">
                    Critic {extras.critic_score}/10
                  </Badge>
                )}
                {extras?.deliverability_score != null && (
                  <Badge variant="outline" className="border-emerald-200 bg-emerald-50 font-mono text-[10px] text-emerald-700">
                    {extras.deliverability_score}/100 Spam-Safe
                  </Badge>
                )}
                {extras?.email_angle && (
                  <Badge variant="outline" className="border-blue-200 bg-blue-50 font-mono text-[10px] text-blue-700">
                    {extras.email_angle}
                  </Badge>
                )}
              </div>
              {reply?.snippet && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs leading-relaxed text-emerald-950">
                  <p className="mb-1 font-semibold">Prospect Reply ({reply.sentiment ?? "replied"})</p>
                  <p>“{reply.snippet}”</p>
                  {reply.suggested_reply && (
                    <p className="mt-2 border-t border-emerald-200 pt-2 text-[11px] text-emerald-800">
                      <span className="font-semibold">AI Suggested Reply: </span>{reply.suggested_reply}
                    </p>
                  )}
                </div>
              )}
              {techStack.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {techStack.map((tech) => (
                    <Badge key={tech} variant="secondary" className="bg-zinc-100 font-mono text-[10px] text-zinc-700">{tech}</Badge>
                  ))}
                </div>
              )}
              {["insufficient_data", "failed"].includes(lead.status) && lead.rejection_reason && !reply && (
                <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
                  <p className="mb-1 font-semibold">{lead.status === "failed" ? "Research failed" : "Insufficient data"}</p>
                  {lead.rejection_reason}
                </div>
              )}
              {steps.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-zinc-800">Step-by-step trace</h3>
                  {steps.map((s, idx) => (
                    <div key={idx} className="rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 text-[11px]">
                      <div className="flex items-center justify-between font-medium text-zinc-700">
                        <span>{s.step}</span>
                        <span className={s.status === "completed" ? "font-mono text-emerald-600" : "font-mono text-zinc-400"}>{s.provider}</span>
                      </div>
                      <p className="mt-0.5 text-zinc-500">{s.summary}</p>
                    </div>
                  ))}
                </div>
              )}
              <div>
                <h3 className="text-xs font-semibold">Verified facts</h3>
                {facts.length ? (
                  <ul className="mt-2 space-y-1.5">
                    {facts.map((fact, index) => (
                      <li key={`${index}-${fact}`} className="flex gap-2 text-xs leading-relaxed text-zinc-600">
                        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-zinc-900" />{fact}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-zinc-400">No verified facts saved.</p>
                )}
              </div>
              <div>
                <h3 className="text-xs font-semibold">Sources</h3>
                {sourceUrls.length ? (
                  <ul className="mt-1.5 space-y-1">
                    {sourceUrls.map((url) => (
                      <li key={url}><a href={url} target="_blank" rel="noreferrer" className="break-all text-xs text-blue-600 hover:underline">{url}</a></li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-xs text-zinc-400">No source URLs available.</p>
                )}
              </div>
            </section>
            <section className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold">4-Touch Email Sequence</h3>
                <Badge variant="secondary" className="font-mono text-[10px]">{lead.word_count ?? 0}w</Badge>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wide text-zinc-400">Subject</p>
                <p className="mt-1 text-sm font-medium">{lead.generated_subject || "No draft generated"}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wide text-zinc-400">Touch 1 — Initial Email</p>
                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-700">{lead.generated_email || "No draft yet."}</p>
              </div>
              {lead.follow_up_body && (
                <div className="border-t border-zinc-200 pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-wide text-zinc-400">Touch 2 — Day 3</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-600">{lead.follow_up_body}</p>
                </div>
              )}
              {extras?.touch3_body && (
                <div className="border-t border-zinc-200 pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-wide text-zinc-400">Touch 3 — Day 7</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-600">{extras.touch3_body}</p>
                </div>
              )}
              {extras?.touch4_body && (
                <div className="border-t border-zinc-200 pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-wide text-zinc-400">Touch 4 — Day 14</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-zinc-600">{extras.touch4_body}</p>
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function LinkedInMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5 fill-current">
      <path d="M20.45 2H3.55C2.69 2 2 2.68 2 3.52v16.96c0 .84.69 1.52 1.55 1.52h16.9c.86 0 1.55-.68 1.55-1.52V3.52c0-.84-.69-1.52-1.55-1.52ZM7.93 18.9H4.98V9.36h2.95v9.54ZM6.46 8.05a1.71 1.71 0 1 1 .02-3.42 1.71 1.71 0 0 1-.02 3.42ZM19.02 18.9h-2.95v-4.64c0-1.11-.02-2.53-1.54-2.53-1.54 0-1.78 1.2-1.78 2.45v4.72H9.8V9.36h2.83v1.3h.04c.39-.74 1.36-1.53 2.8-1.53 3 0 3.55 1.97 3.55 4.54v5.23Z" />
    </svg>
  );
}
