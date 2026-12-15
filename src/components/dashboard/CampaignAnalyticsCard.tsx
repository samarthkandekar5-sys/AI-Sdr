"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, Check, CloudCog, Copy, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import type { Client, Lead } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type ProofMeta = {
  sequence_extras?: { email_angle?: string };
  campaign_tracking?: { email_angle?: string; touch3_sent_at?: string; touch4_sent_at?: string };
  reply_info?: { sentiment?: string };
};

function getProof(lead: Lead): ProofMeta {
  const s = lead.research_summary;
  return s && typeof s === "object" && !Array.isArray(s) ? (s as ProofMeta) : {};
}

export function formatMinutesAgo(iso?: string | null, now = new Date()): string {
  if (!iso) return "Never";
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "Just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function isCloudCronHealthy(client: Client, now = new Date()): boolean {
  const last = client.campaign_config?.last_cloud_cron_at;
  if (!last) return false;
  const ageMs = now.getTime() - new Date(last).getTime();
  return Number.isFinite(ageMs) && ageMs <= 12 * 60_000;
}

export function CronSetupDialog({
  open,
  onOpenChange,
  client,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
}) {
  const [copied, setCopied] = useState<"" | "sql" | "url">("");
  const origin = typeof window !== "undefined" ? window.location.origin : "https://sdr-beta.vercel.app";
  const cronUrl = `${origin}/api/cron/drip-sender`;
  const lastCron = client.campaign_config?.last_cloud_cron_at;

  const pgCronSql = `create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove old schedule if re-running
do $$
begin
  perform cron.unschedule('signaldesk-drip-sender');
exception when others then null;
end $$;

-- Trigger Signaldesk every 2 minutes 24/7 directly from Supabase Cloud
select cron.schedule(
  'signaldesk-drip-sender',
  '*/2 * * * *',
  $$
  select net.http_get(
    url := '${cronUrl}',
    headers := jsonb_build_object(
      'Authorization', 'Bearer REPLACE_WITH_YOUR_VERCEL_CRON_SECRET'
    ),
    timeout_milliseconds := 30000
  ) as request_id;
  $$
);`;

  async function copyText(kind: "sql" | "url", text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(kind);
    toast.success(kind === "sql" ? "Supabase pg_cron SQL copied!" : "Cron URL copied!");
    window.setTimeout(() => setCopied(""), 2_000);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CloudCog className="size-4 text-indigo-600" />
            24/7 Cloud Autopilot Setup (Send While Laptop Is Off)
          </DialogTitle>
          <DialogDescription>
            Last verified Cloud Cron ping: <strong>{formatMinutesAgo(lastCron)}</strong>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-emerald-950">Option A (Recommended · $0 Forever): Supabase pg_cron + pg_net</p>
                <p className="mt-0.5 text-[11px] text-emerald-800">
                  Runs directly inside your Supabase database every 2 minutes — never times out at 30s and never auto-disables.
                </p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyText("sql", pgCronSql)} className="h-7 gap-1 bg-white text-[11px]">
                {copied === "sql" ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
                Copy SQL
              </Button>
            </div>
            <pre className="mt-3 overflow-x-auto rounded-lg border border-emerald-200 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100">
              {pgCronSql}
            </pre>
            <ol className="mt-2.5 list-decimal space-y-1 pl-4 text-[11px] text-emerald-900">
              <li>Open <strong>Supabase Dashboard &rarr; SQL Editor</strong> and paste the SQL above.</li>
              <li>Replace <code>REPLACE_WITH_YOUR_VERCEL_CRON_SECRET</code> with your <code>CRON_SECRET</code> from Vercel Environment Variables.</li>
              <li>Click <strong>Run</strong>. Within 2 minutes, Signaldesk will show a green <strong>24/7 Cloud Active</strong> badge.</li>
            </ol>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-zinc-900">Option B: External cron-job.org Checklist</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void copyText("url", cronUrl)} className="h-7 gap-1 bg-white text-[11px]">
                {copied === "url" ? <Check className="size-3 text-emerald-600" /> : <Copy className="size-3" />}
                Copy URL
              </Button>
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-zinc-600">
              <li>Endpoint URL: <code>{cronUrl}</code></li>
              <li>Method: <code>GET</code> · Schedule: Every <code>2 minutes</code></li>
              <li>Header: Key <code>Authorization</code> · Value <code>Bearer &lt;your Vercel CRON_SECRET&gt;</code></li>
              <li>Make sure the job status on cron-job.org is <strong>Enabled</strong> (IMAP scanning now runs in ~2s so 30s timeouts will not happen again).</li>
            </ul>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CampaignAnalyticsCard({ client }: { client: Client }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [cronDialogOpen, setCronDialogOpen] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch(`/api/leads?client_id=${encodeURIComponent(client.id)}`, { cache: "no-store" });
        const data = await readApiResponse<{ leads: Lead[] }>(res);
        if (active) setLeads(data.leads);
      } catch {
        // ignore transient error
      }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [client.id]);

  const metrics = useMemo(() => {
    const contacted = leads.filter((l) => Boolean(l.sent_at));
    const bounced = leads.filter((l) => getProof(l).reply_info?.sentiment === "bounce");
    const humanReplies = leads.filter((l) => {
      const s = getProof(l).reply_info?.sentiment;
      return Boolean(s && s !== "bounce" && s !== "ooo");
    });
    const positiveReplies = humanReplies.filter((l) => getProof(l).reply_info?.sentiment === "positive");
    const deliveredCount = Math.max(0, contacted.length - bounced.length);
    const bounceRate = contacted.length ? (bounced.length / contacted.length) * 100 : 0;
    const replyRate = deliveredCount ? (humanReplies.length / deliveredCount) * 100 : 0;
    const positiveRate = deliveredCount ? (positiveReplies.length / deliveredCount) * 100 : 0;

    const t1 = contacted.length;
    const t2 = leads.filter((l) => Boolean(l.follow_up_sent_at)).length;
    const t3 = leads.filter((l) => Boolean(getProof(l).campaign_tracking?.touch3_sent_at)).length;
    const t4 = leads.filter((l) => Boolean(getProof(l).campaign_tracking?.touch4_sent_at)).length;

    const angleMap = new Map<string, { sent: number; replies: number; positive: number }>();
    for (const lead of contacted) {
      const proof = getProof(lead);
      const angle = proof.campaign_tracking?.email_angle || proof.sequence_extras?.email_angle || "Standard AI";
      const entry = angleMap.get(angle) ?? { sent: 0, replies: 0, positive: 0 };
      entry.sent += 1;
      const sentiment = proof.reply_info?.sentiment;
      if (sentiment && sentiment !== "bounce" && sentiment !== "ooo") entry.replies += 1;
      if (sentiment === "positive") entry.positive += 1;
      angleMap.set(angle, entry);
    }

    const angleStats = [...angleMap.entries()]
      .map(([angle, stat]) => ({
        angle,
        ...stat,
        replyRate: stat.sent ? (stat.replies / stat.sent) * 100 : 0,
      }))
      .sort((a, b) => b.replyRate - a.replyRate || b.sent - a.sent);

    return {
      total: leads.length,
      contacted: contacted.length,
      delivered: deliveredCount,
      bounced: bounced.length,
      humanReplies: humanReplies.length,
      positiveReplies: positiveReplies.length,
      bounceRate,
      replyRate,
      positiveRate,
      t1,
      t2,
      t3,
      t4,
      angleStats,
    };
  }, [leads]);

  const cronHealthy = isCloudCronHealthy(client);
  const lastCron = client.campaign_config?.last_cloud_cron_at;
  const pausedReason = client.campaign_config?.paused_reason;

  return (
    <>
      <div className="space-y-4">
        {pausedReason && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="size-4 shrink-0 text-rose-600" />
              <span><strong>Campaign Auto-Paused:</strong> {pausedReason}</span>
            </div>
          </div>
        )}

        <Card className="rounded-xl border-zinc-200/80 bg-white py-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4">
            <div className="flex items-start gap-3">
              <span className="flex size-9 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-800">
                <BarChart3 className="size-4" />
              </span>
              <div>
                <CardTitle className="text-sm font-semibold tracking-tight">Outbound Analytics, Bounce Shield &amp; Cloud Autopilot</CardTitle>
                <CardDescription className="mt-0.5 text-xs text-zinc-500">
                  Real delivery funnel, 4-touch breakdown, and A/B copy angle conversion performance.
                </CardDescription>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className={
                  cronHealthy
                    ? "gap-1.5 border-emerald-200 bg-emerald-50 text-[11px] text-emerald-700"
                    : "gap-1.5 border-amber-300 bg-amber-50 text-[11px] text-amber-800"
                }
              >
                {cronHealthy ? <ShieldCheck className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
                {cronHealthy ? `24/7 Cloud Cron · ${formatMinutesAgo(lastCron)}` : `Cloud Cron Idle · ${formatMinutesAgo(lastCron)}`}
              </Badge>
              <Button type="button" size="sm" variant="outline" onClick={() => setCronDialogOpen(true)} className="h-7 gap-1.5 text-xs">
                <CloudCog className="size-3.5" />Setup Cloud Cron
              </Button>
            </div>
          </CardHeader>

          <CardContent className="space-y-5 p-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Contacted (T1)</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{metrics.contacted}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">of {metrics.total} leads</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Delivered</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-emerald-700">{metrics.delivered}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">Excl. {metrics.bounced} bounces</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Bounce Shield</p>
                <p className={`mt-1 text-xl font-semibold tabular-nums ${metrics.bounceRate >= 5 ? "text-rose-600" : metrics.bounceRate >= 2 ? "text-amber-600" : "text-emerald-700"}`}>
                  {metrics.bounceRate.toFixed(1)}%
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">Auto-pause at 8%</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Human Replies</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-indigo-700">{metrics.replyRate.toFixed(1)}%</p>
                <p className="mt-0.5 text-[11px] text-slate-500">{metrics.humanReplies} replied</p>
              </div>
              <div className="col-span-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:col-span-1">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">Positive Rate</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-emerald-700">{metrics.positiveRate.toFixed(1)}%</p>
                <p className="mt-0.5 text-[11px] text-slate-500">{metrics.positiveReplies} interested</p>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-slate-200 p-4">
                <p className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  4-Touch Sequence Volume
                </p>
                <div className="space-y-2.5 text-xs">
                  {[
                    ["Touch 1 (Initial)", metrics.t1],
                    ["Touch 2 (Day 3 Follow-up)", metrics.t2],
                    ["Touch 3 (Day 7 Angle)", metrics.t3],
                    ["Touch 4 (Day 14 Breakup)", metrics.t4],
                  ].map(([label, count]) => {
                    const num = Number(count);
                    const pct = metrics.t1 ? Math.round((num / metrics.t1) * 100) : 0;
                    return (
                      <div key={String(label)} className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-700">{label}</span>
                          <span className="font-mono font-medium tabular-nums text-slate-900">{num}</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 p-4">
                <p className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Copy Angle A/B Leaderboard
                </p>
                {!metrics.angleStats.length ? (
                  <p className="text-xs text-slate-400">Angle conversion stats appear as emails are sent.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {metrics.angleStats.map((row) => (
                      <div key={row.angle} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-800">{row.angle}</p>
                          <p className="text-[11px] text-slate-500">{row.sent} sent · {row.replies} replies · {row.positive} positive</p>
                        </div>
                        <Badge variant="outline" className="font-mono text-[11px] tabular-nums text-indigo-700">
                          {row.replyRate.toFixed(0)}%
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <CronSetupDialog open={cronDialogOpen} onOpenChange={setCronDialogOpen} client={client} />
    </>
  );
}
