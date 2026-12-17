"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, LoaderCircle, Sparkles, WandSparkles, X } from "lucide-react";
import { toast } from "sonner";
import type { Lead } from "@/lib/supabase/types";
import type { ResearchStep } from "@/lib/schemas/sdr";
import { readApiResponse } from "@/lib/api-response";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Proof = {
  verified_facts?: unknown;
  source_urls?: unknown;
  pain_angle?: unknown;
  personalization_hook?: unknown;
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
};

function getProof(value: Lead["research_summary"]): Proof {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Proof) : {};
}
function words(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).length;
}
const presets = ["Tighter (<65w)", "Sharper executive hook", "Focus on pipeline ROI", "Softer CTA"];

type TouchTab = "touch1" | "touch2" | "touch3" | "touch4";

export function ApprovalStudioDialog({
  open,
  onOpenChange,
  queue,
  initialLeadId,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queue: Lead[];
  initialLeadId: string | null;
  onChanged: (lead: Lead) => void;
}) {
  const [activeId, setActiveId] = useState(initialLeadId);
  const effectiveId = useMemo(
    () => (queue.some((item) => item.id === activeId) ? activeId : initialLeadId ?? queue[0]?.id ?? null),
    [queue, activeId, initialLeadId],
  );
  const lead = useMemo(() => queue.find((item) => item.id === effectiveId) ?? null, [queue, effectiveId]);
  const initialProof = lead ? getProof(lead.research_summary) : {};

  const [touchTab, setTouchTab] = useState<TouchTab>("touch1");
  const [subject, setSubject] = useState(() => lead?.generated_subject ?? "");
  const [body, setBody] = useState(() => lead?.generated_email ?? "");
  const [followUpBody, setFollowUpBody] = useState(() => lead?.follow_up_body ?? "");
  const [touch3Body, setTouch3Body] = useState(() => initialProof.sequence_extras?.touch3_body ?? "");
  const [touch4Body, setTouch4Body] = useState(() => initialProof.sequence_extras?.touch4_body ?? "");
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState<"rewrite" | "approve" | "reject" | null>(null);

  const count = words(body);
  const followUpCount = words(followUpBody);
  const proof = lead ? getProof(lead.research_summary) : {};
  const facts = Array.isArray(proof.verified_facts) ? proof.verified_facts.filter((x): x is string => typeof x === "string") : [];
  const sources = Array.isArray(proof.source_urls) ? proof.source_urls.filter((x): x is string => typeof x === "string") : lead?.source_urls ?? [];
  const steps = Array.isArray(proof.research_steps) ? (proof.research_steps as ResearchStep[]) : [];
  const techStack = Array.isArray(proof.detected_tech_stack) ? proof.detected_tech_stack.filter((x): x is string => typeof x === "string") : [];
  const signals = Array.isArray(proof.recent_signals) ? proof.recent_signals.filter((x): x is string => typeof x === "string") : [];
  const criticScore = proof.sequence_extras?.critic_score;
  const deliverabilityScore = proof.sequence_extras?.deliverability_score;
  const emailAngle = proof.sequence_extras?.email_angle;
  const criticFeedback = proof.sequence_extras?.critic_feedback;

  const selectLead = useCallback((next: Lead | null) => {
    const nextProof = next ? getProof(next.research_summary) : {};
    setActiveId(next?.id ?? null);
    setTouchTab("touch1");
    setSubject(next?.generated_subject ?? "");
    setBody(next?.generated_email ?? "");
    setFollowUpBody(next?.follow_up_body ?? "");
    setTouch3Body(nextProof.sequence_extras?.touch3_body ?? "");
    setTouch4Body(nextProof.sequence_extras?.touch4_body ?? "");
    setInstruction("");
  }, []);

  const advance = useCallback((currentId: string) => {
    const currentIndex = queue.findIndex((item) => item.id === currentId);
    const next = currentIndex >= 0 ? queue[currentIndex + 1] : queue[0];
    selectLead(next ?? null);
    if (!next) toast.success("Review queue complete.");
  }, [queue, selectLead]);

  async function rewrite(override?: string) {
    if (!lead) return;
    const prompt = (override ?? instruction).trim();
    if (!prompt) { toast.error("Enter a rewrite instruction first."); return; }
    setBusy("rewrite");
    try {
      const response = await fetch(`/api/leads/${lead.id}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: prompt }),
      });
      const result = await readApiResponse<{ lead: Lead }>(response);
      onChanged(result.lead);
      const nextProof = getProof(result.lead.research_summary);
      setSubject(result.lead.generated_subject ?? "");
      setBody(result.lead.generated_email ?? "");
      setFollowUpBody(result.lead.follow_up_body ?? "");
      setTouch3Body(nextProof.sequence_extras?.touch3_body ?? "");
      setTouch4Body(nextProof.sequence_extras?.touch4_body ?? "");
      setInstruction("");
      toast.success("4-touch sequence rewritten.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not rewrite the draft.");
    } finally {
      setBusy(null);
    }
  }

  const act = useCallback(async (kind: "approve" | "reject") => {
    if (!lead) return;
    setBusy(kind);
    try {
      const response = await fetch(`/api/leads/${lead.id}/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          kind === "approve"
            ? { subject, body, follow_up_body: followUpBody, touch3_body: touch3Body, touch4_body: touch4Body }
            : {},
        ),
      });
      const result = await readApiResponse<{ lead: Lead; message?: string; warning?: string }>(response);
      onChanged(result.lead);
      if (result.warning) toast.warning(result.warning);
      else toast.success(result.message ?? (kind === "approve" ? "Lead approved." : "Lead rejected."));
      advance(lead.id);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : `Could not ${kind} this lead.`);
    } finally {
      setBusy(null);
    }
  }, [lead, subject, body, followUpBody, touch3Body, touch4Body, onChanged, advance]);

  useEffect(() => {
    if (!open || !lead) return;
    const activeLeadId = lead.id;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))) return;
      if (event.key.toLowerCase() === "a" && !busy && count < 96 && subject.trim() && body.trim()) {
        event.preventDefault();
        void act("approve");
      } else if (event.key.toLowerCase() === "r" && !busy) {
        event.preventDefault();
        void act("reject");
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const index = queue.findIndex((item) => item.id === activeLeadId);
        const nextIndex = index + (event.key === "ArrowRight" ? 1 : -1);
        if (nextIndex >= 0 && nextIndex < queue.length) selectLead(queue[nextIndex]);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, lead, busy, count, subject, body, queue, act, selectLead]);

  const touchTabs: Array<{ id: TouchTab; label: string; day: string; wordsCount: number; limit: number }> = [
    { id: "touch1", label: "Touch 1", day: "Day 1", wordsCount: count, limit: 95 },
    { id: "touch2", label: "Touch 2", day: "Day 3", wordsCount: followUpCount, limit: 40 },
    { id: "touch3", label: "Touch 3", day: "Day 7", wordsCount: words(touch3Body), limit: 68 },
    { id: "touch4", label: "Touch 4", day: "Day 14", wordsCount: words(touch4Body), limit: 40 },
  ];

  const activeTabMeta = touchTabs.find((t) => t.id === touchTab)!;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[95vh] overflow-y-auto border-zinc-200 bg-[#F9FAFB] p-0 sm:max-w-6xl">
        <DialogHeader className="sticky top-0 z-10 border-b border-zinc-200/80 bg-white/95 px-6 py-3.5 pr-12 backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <DialogTitle className="text-base font-semibold tracking-tight text-zinc-900">
                {lead ? `${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim() || lead.email : "Review Studio"}
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-xs text-zinc-500">
                {lead
                  ? `${lead.job_title || "Executive"} at ${lead.company_name || lead.company_domain || "Company"} · ${lead.email}`
                  : "All drafts in this queue have been reviewed."}
              </DialogDescription>
            </div>
            {lead && (
              <div className="flex flex-wrap items-center gap-2">
                {criticScore != null && (
                  <Badge variant="outline" className="border-violet-200 bg-violet-50 font-mono text-[11px] text-violet-700">
                    Critic {criticScore}/10
                  </Badge>
                )}
                {deliverabilityScore != null && (
                  <Badge variant="outline" className="border-blue-200 bg-blue-50 font-mono text-[11px] text-blue-700">
                    {deliverabilityScore}/100 Safe
                  </Badge>
                )}
                {emailAngle && (
                  <Badge variant="outline" className="border-zinc-200 bg-zinc-50 font-mono text-[11px] text-zinc-700">
                    {emailAngle}
                  </Badge>
                )}
                <Badge variant="outline" className="border-emerald-200 bg-emerald-50 font-mono text-[11px] text-emerald-700">
                  Research {lead.confidence_score ?? "—"}/10
                </Badge>
                <div className="ml-1 flex items-center gap-1.5">
                  <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void act("reject")} className="h-8 gap-1 text-xs">
                    {busy === "reject" ? <LoaderCircle className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
                    Reject
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busy) || !subject.trim() || !body.trim() || count >= 96 || followUpCount > 40}
                    onClick={() => void act("approve")}
                    className="h-8 gap-1.5 bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    {busy === "approve" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                    Approve &amp; Queue
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogHeader>

        {lead ? (
          <>
            <div className="grid gap-5 p-6 lg:grid-cols-12">
              {/* Left Pane: Intelligence Dossier */}
              <section className="space-y-4 rounded-xl border border-zinc-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)] lg:col-span-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    Intelligence Dossier
                  </h3>
                  <span className="font-mono text-[10px] text-zinc-400">
                    {Math.max(1, queue.findIndex((item) => item.id === lead.id) + 1)} / {queue.length}
                  </span>
                </div>

                {techStack.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {techStack.map((tech) => (
                      <span key={tech} className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[10px] text-zinc-700">
                        {tech}
                      </span>
                    ))}
                  </div>
                )}

                {signals.length > 0 && (
                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3 text-xs text-emerald-950">
                    <p className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-700">
                      90-Day Buying Signals
                    </p>
                    <ul className="space-y-1">
                      {signals.map((sig, i) => <li key={i}>• {sig}</li>)}
                    </ul>
                  </div>
                )}

                {typeof proof.pain_angle === "string" && proof.pain_angle && (
                  <div className="rounded-xl border border-blue-200/70 bg-blue-50/60 p-3 text-xs leading-relaxed text-blue-950">
                    <p className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-blue-700">
                      Client-Matched Angle
                    </p>
                    {proof.pain_angle}
                  </div>
                )}

                {criticFeedback && (
                  <div className="rounded-xl border border-violet-200/70 bg-violet-50/50 p-3 text-[11px] leading-relaxed text-violet-950">
                    <span className="font-semibold">Critic Note: </span>{criticFeedback}
                  </div>
                )}

                {steps.length > 0 && (
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {steps.map((s, idx) => (
                      <div key={idx} className="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-2 text-[11px]">
                        <div className="flex items-center justify-between font-medium text-zinc-700">
                          <span className="truncate">{s.step}</span>
                          <span className={`font-mono text-[10px] ${s.status === "completed" ? "text-emerald-600" : "text-zinc-400"}`}>
                            {s.provider}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-zinc-500">{s.summary}</p>
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Verified Facts</p>
                  {facts.length ? (
                    <ul className="mt-2 space-y-1.5">
                      {facts.map((fact, index) => (
                        <li key={`${index}-${fact}`} className="text-xs leading-relaxed text-zinc-700">• {fact}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-zinc-400">No verified facts saved.</p>
                  )}
                </div>

                <div>
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Sources</p>
                  <div className="mt-1.5 space-y-1">
                    {sources.map((url) => (
                      <a key={url} className="flex items-center gap-1.5 break-all text-xs text-blue-600 hover:underline" href={url} target="_blank" rel="noreferrer">
                        {url}<ExternalLink className="size-3 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              </section>

              {/* Right Pane: Inbox-True 4-Touch Composer */}
              <section className="flex flex-col gap-3.5 lg:col-span-7">
                <div className="overflow-hidden rounded-xl border border-zinc-200/90 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
                  {/* Touch Step Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/80 px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {touchTabs.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setTouchTab(item.id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-all ${
                            touchTab === item.id
                              ? "bg-zinc-900 text-white shadow-xs"
                              : "text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900"
                          }`}
                        >
                          <span>{item.label}</span>
                          <span className={`font-mono text-[10px] ${touchTab === item.id ? "text-zinc-300" : "text-zinc-400"}`}>
                            {item.day}
                          </span>
                        </button>
                      ))}
                    </div>
                    <Badge
                      variant="outline"
                      className={`font-mono text-[10px] ${
                        activeTabMeta.wordsCount <= activeTabMeta.limit
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-rose-200 bg-rose-50 text-rose-700"
                      }`}
                    >
                      {activeTabMeta.wordsCount} / {activeTabMeta.limit}w
                    </Badge>
                  </div>

                  {/* Simulated Email Envelope Header */}
                  <div className="divide-y divide-zinc-100 border-b border-zinc-100 px-4 text-xs">
                    <div className="flex items-center gap-2 py-2 text-zinc-500">
                      <span className="w-14 font-mono text-[11px] text-zinc-400">To</span>
                      <span className="font-medium text-zinc-800">{lead.email}</span>
                    </div>
                    <div className="flex items-center gap-2 py-1.5">
                      <span className="w-14 shrink-0 font-mono text-[11px] text-zinc-400">Subject</span>
                      <Input
                        value={touchTab === "touch1" ? subject : `Re: ${subject}`}
                        onChange={(event) => {
                          if (touchTab === "touch1") setSubject(event.target.value);
                        }}
                        readOnly={touchTab !== "touch1"}
                        className="h-8 border-0 bg-transparent px-0 text-sm font-medium text-zinc-900 shadow-none focus-visible:ring-0"
                      />
                    </div>
                  </div>

                  {/* Email Body Composer */}
                  <div className="p-4">
                    {touchTab === "touch1" && (
                      <Textarea
                        rows={10}
                        value={body}
                        onChange={(event) => setBody(event.target.value)}
                        className="min-h-[240px] resize-y border-0 bg-transparent p-0 text-[14px] leading-[1.65] text-zinc-800 shadow-none focus-visible:ring-0"
                      />
                    )}
                    {touchTab === "touch2" && (
                      <Textarea
                        rows={8}
                        value={followUpBody}
                        onChange={(event) => setFollowUpBody(event.target.value)}
                        placeholder="Day-3 casual reply-thread nudge..."
                        className="min-h-[200px] resize-y border-0 bg-transparent p-0 text-[14px] leading-[1.65] text-zinc-800 shadow-none focus-visible:ring-0"
                      />
                    )}
                    {touchTab === "touch3" && (
                      <Textarea
                        rows={9}
                        value={touch3Body}
                        onChange={(event) => setTouch3Body(event.target.value)}
                        placeholder="Day-7 fresh angle or case study..."
                        className="min-h-[220px] resize-y border-0 bg-transparent p-0 text-[14px] leading-[1.65] text-zinc-800 shadow-none focus-visible:ring-0"
                      />
                    )}
                    {touchTab === "touch4" && (
                      <Textarea
                        rows={8}
                        value={touch4Body}
                        onChange={(event) => setTouch4Body(event.target.value)}
                        placeholder="Day-14 polite breakup..."
                        className="min-h-[200px] resize-y border-0 bg-transparent p-0 text-[14px] leading-[1.65] text-zinc-800 shadow-none focus-visible:ring-0"
                      />
                    )}
                  </div>
                </div>

                {/* Compact AI Rewrite Bar */}
                <div className="space-y-2.5 rounded-xl border border-zinc-200/80 bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800">
                      <Sparkles className="size-3.5 text-blue-600" />Instant AI Polish
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {presets.map((item) => (
                        <button
                          key={item}
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => { setInstruction(item); void rewrite(item); }}
                          className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50"
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={instruction}
                      onChange={(event) => setInstruction(event.target.value)}
                      placeholder="Custom instruction (e.g., mention their HubSpot stack in line 1)..."
                      className="h-9 border-zinc-200 bg-zinc-50/60 text-xs focus-visible:bg-white"
                      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void rewrite(); } }}
                    />
                    <Button
                      type="button"
                      disabled={Boolean(busy) || !instruction.trim()}
                      onClick={() => void rewrite()}
                      className="h-9 shrink-0 gap-1.5 bg-[#111318] px-3.5 text-xs text-white hover:bg-zinc-800"
                    >
                      {busy === "rewrite" ? <LoaderCircle className="size-3.5 animate-spin" /> : <WandSparkles className="size-3.5" />}
                      Rewrite
                    </Button>
                  </div>
                </div>
              </section>
            </div>

            {/* Studio Footer Bar */}
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200/80 bg-white/95 px-6 py-3 backdrop-blur-md">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
                <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-zinc-600">A</span> Approve
                <span className="ml-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-zinc-600">R</span> Reject
                <span className="ml-1 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-zinc-600">← →</span> Switch Lead
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void act("reject")} className="h-9 gap-1.5 text-xs">
                  {busy === "reject" ? <LoaderCircle className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
                  Reject
                </Button>
                <Button
                  type="button"
                  disabled={Boolean(busy) || !subject.trim() || !body.trim() || count >= 70 || followUpCount > 40}
                  onClick={() => void act("approve")}
                  className="h-9 gap-1.5 bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  {busy === "approve" ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                  Approve &amp; Queue
                </Button>
              </div>
            </div>
          </>
        ) : (
          <div className="py-16 text-center text-sm text-zinc-500">No leads are waiting for review.</div>
        )}
      </DialogContent>
    </Dialog>
  );
}
