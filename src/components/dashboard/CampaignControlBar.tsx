"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Inbox, LoaderCircle, Pause, Play, Send, Share2 } from "lucide-react";
import { toast } from "sonner";
import type { CampaignConfig, Client } from "@/lib/supabase/types";
import { DEFAULT_CAMPAIGN_CONFIG } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const timezones = [
  ["America/New_York", "USA Eastern (EST/EDT - New York)"],
  ["America/Chicago", "USA Central (CST/CDT - Chicago)"],
  ["America/Denver", "USA Mountain (MST/MDT - Denver)"],
  ["America/Los_Angeles", "USA Pacific (PST/PDT - California)"],
  ["Europe/London", "UK (GMT/BST - London)"],
  ["Asia/Kolkata", "India (IST - Mumbai/Nagpur)"],
] as const;

const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
type Props = { client: Client; onSaved: (client: Client) => void };
type CycleResult = { clients?: Array<{ action: string; local_time: string; next_send_after: string | null; replies_detected?: number; error?: string }> };
type HeartbeatStatus = NonNullable<CycleResult["clients"]>[number];

function configuration(client: Client): CampaignConfig {
  return { ...DEFAULT_CAMPAIGN_CONFIG, ...(client.campaign_config ?? {}) };
}

export function CampaignControlBar({ client, onSaved }: Props) {
  const config = useMemo(() => configuration(client), [client]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(config);
  const [clock, setClock] = useState(() => new Date());
  const [lastResult, setLastResult] = useState<HeartbeatStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);
  const [checkingReplies, setCheckingReplies] = useState(false);
  const [sharingPortal, setSharingPortal] = useState(false);

  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  const syncClientState = useCallback(async () => {
    try {
      const response = await fetch(`/api/clients/${client.id}`, { cache: "no-store" });
      const result = await readApiResponse<{ client: Client }>(response);
      onSavedRef.current(result.client);
    } catch {
      // ignore transient sync failures
    }
  }, [client.id]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!config.is_active) return;
    let cancelled = false;
    const ping = async () => {
      try {
        const response = await fetch("/api/cron/drip-sender", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId: client.id }),
        });
        const result = await readApiResponse<CycleResult>(response);
        const outcome = result.clients?.[0];
        if (!cancelled && outcome) {
          setLastResult(outcome);
          if (outcome.action.startsWith("sent_") || (outcome.replies_detected ?? 0) > 0) {
            void syncClientState();
          }
        }
      } catch (error) {
        if (!cancelled) {
          setLastResult({
            action: "queue_empty",
            local_time: "",
            next_send_after: null,
            error: error instanceof Error ? error.message : "Scheduler heartbeat failed.",
          });
        }
      }
    };
    void ping();
    const timer = window.setInterval(() => void ping(), 45_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [client.id, config.is_active, syncClientState]);

  const localClock = new Intl.DateTimeFormat("en-US", {
    timeZone: config.timezone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(clock);

  const countdownTarget = lastResult?.next_send_after ?? config.next_send_after;
  const status = !config.is_active
    ? "Campaign Paused"
    : lastResult?.error
      ? lastResult.error
      : lastResult?.action === "daily_limit_reached"
        ? "Daily limit reached (campaign or inbox cap)"
        : lastResult?.action === "outside_window"
          ? `Waiting · Opens ${config.window_start} ${timezones.find(([zone]) => zone === config.timezone)?.[1].split(" (")[0] ?? config.timezone}`
          : lastResult?.action === "queue_empty"
            ? "Running · Queue empty (approve leads to send)"
            : countdownTarget && new Date(countdownTarget) > clock
              ? (() => {
                  const seconds = Math.ceil((new Date(countdownTarget).getTime() - clock.getTime()) / 1000);
                  return `Running · Next email in ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
                })()
              : "Running · Queue ready";

  async function save(next: CampaignConfig) {
    setSaving(true);
    try {
      const response = await fetch(`/api/clients/${client.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaign_config: next }),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onSaved(result.client);
      toast.success("Campaign settings saved.");
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Campaign settings could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function sendNext() {
    setSendingNow(true);
    try {
      const response = await fetch("/api/cron/drip-sender", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: client.id, forceSendOne: true }),
      });
      const result = await readApiResponse<CycleResult>(response);
      const outcome = result.clients?.[0];
      if (outcome) setLastResult(outcome);
      if (outcome?.error) toast.error(outcome.error);
      else if (outcome?.action.startsWith("sent_")) {
        void syncClientState();
        toast.success(outcome.action === "sent_initial" ? "Next campaign email sent." : "Follow-up touch sent in the original Gmail thread.");
      } else {
        toast.info(`No email sent: ${outcome?.action ?? "no eligible campaign"}.`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send the next campaign email.");
    } finally {
      setSendingNow(false);
    }
  }

  async function checkRepliesNow() {
    setCheckingReplies(true);
    try {
      const response = await fetch(`/api/clients/${client.id}/check-replies`, { method: "POST" });
      const result = await readApiResponse<{ summary: { checked_accounts: number; replies_detected: number; replies_forwarded?: number; bounces_detected: number; errors: string[] } }>(response);
      const { checked_accounts, replies_detected, replies_forwarded = 0, bounces_detected, errors } = result.summary;
      if (replies_detected > 0 || bounces_detected > 0) void syncClientState();
      const forwardNote = replies_forwarded > 0 ? ` (${replies_forwarded} forwarded)` : "";
      if (errors.length) toast.warning(`Checked ${checked_accounts} inbox(es): ${replies_detected} replies${forwardNote}, ${bounces_detected} bounces. Warning: ${errors[0]}`);
      else toast.success(`Scanned ${checked_accounts} inbox(es): ${replies_detected} new replies${forwardNote}, ${bounces_detected} bounces.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Reply scan failed.");
    } finally {
      setCheckingReplies(false);
    }
  }

  async function shareClientPortal() {
    setSharingPortal(true);
    try {
      let token = config.portal_token;
      if (!token) {
        token = crypto.randomUUID().replaceAll("-", "");
        const response = await fetch(`/api/clients/${client.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ campaign_config: { ...config, portal_token: token } }),
        });
        const result = await readApiResponse<{ client: Client }>(response);
        onSaved(result.client);
      }
      const url = `${window.location.origin}/portal/${client.id}?token=${encodeURIComponent(token)}`;
      await navigator.clipboard.writeText(url);
      toast.success("Client portal link copied! Share this live read-only URL with your client.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not generate portal link.");
    } finally {
      setSharingPortal(false);
    }
  }

  return (
    <>
      <Card className="rounded-xl border-zinc-200/80 bg-white py-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex min-w-0 items-center gap-3.5">
            <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl border ${config.is_active ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-zinc-200 bg-zinc-50 text-zinc-600"}`}>
              {config.is_active ? <Pause className="size-4" /> : <Play className="size-4" />}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-zinc-900">Campaign Autopilot · 4-Touch</h2>
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${config.is_active ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-zinc-200 bg-zinc-100 text-zinc-600"}`}>
                  <span className={`size-1.5 rounded-full ${config.is_active ? "bg-emerald-500" : "bg-zinc-400"}`} />
                  {config.is_active ? "RUNNING" : "PAUSED"}
                </span>
              </div>
              <p className="mt-1 font-mono text-[11px] text-zinc-500">
                {timezones.find(([zone]) => zone === config.timezone)?.[1].split(" (")[0] ?? config.timezone}: {localClock}
                <span className="mx-1.5 text-zinc-300">·</span>
                {status}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={sharingPortal} onClick={() => void shareClientPortal()} className="h-8 gap-1.5 text-xs">
              {sharingPortal ? <LoaderCircle className="size-3.5 animate-spin" /> : <Share2 className="size-3.5" />}
              Client Portal Link
            </Button>
            <Button type="button" variant="outline" disabled={checkingReplies} onClick={() => void checkRepliesNow()} className="h-8 gap-1.5 text-xs">
              {checkingReplies ? <LoaderCircle className="size-3.5 animate-spin" /> : <Inbox className="size-3.5" />}
              Check Replies
            </Button>
            <Button type="button" variant="outline" onClick={() => { setDraft(config); setOpen(true); }} className="h-8 gap-1.5 text-xs">
              <CalendarClock className="size-3.5" />Settings
            </Button>
            <Button type="button" variant="outline" disabled={sendingNow} onClick={() => void sendNext()} className="h-8 gap-1.5 text-xs">
              {sendingNow ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
              Send 1 Next
            </Button>
            <Button
              type="button"
              onClick={() => void save({ ...config, is_active: !config.is_active })}
              disabled={saving}
              className={config.is_active ? "h-8 bg-amber-500 px-3.5 text-xs font-semibold text-white hover:bg-amber-600" : "h-8 bg-[#111318] px-3.5 text-xs font-semibold text-white hover:bg-zinc-800"}
            >
              {config.is_active ? "Pause Campaign" : "Start Campaign"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Campaign, 4-Touch Sequence &amp; Instant Alerts</DialogTitle>
            <DialogDescription>Configure sending schedule, 4-touch cadence, and Slack/Telegram reply alerts.</DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            <label className="block space-y-1.5 text-xs font-medium">
              Target region / timezone
              <select className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm" value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}>
                {timezones.map(([zone, label]) => <option key={zone} value={zone}>{label}</option>)}
              </select>
            </label>

            <div>
              <p className="mb-2 text-xs font-medium">Sending window and active days</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">Start time<Input type="time" value={draft.window_start} onChange={(e) => setDraft({ ...draft, window_start: e.target.value })} /></label>
                <label className="space-y-1 text-xs">End time<Input type="time" value={draft.window_end} onChange={(e) => setDraft({ ...draft, window_end: e.target.value })} /></label>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {dayNames.map((day, index) => (
                  <button
                    type="button"
                    key={day}
                    onClick={() => setDraft({
                      ...draft,
                      active_days: draft.active_days.includes(index)
                        ? draft.active_days.filter((value) => value !== index)
                        : [...draft.active_days, index].sort(),
                    })}
                    className={`rounded-full border px-3 py-1.5 text-xs ${draft.active_days.includes(index) ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 bg-white text-slate-600"}`}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <label className="space-y-1 text-xs">Min gap (min)<Input type="number" min={1} value={draft.min_gap_minutes} onChange={(e) => setDraft({ ...draft, min_gap_minutes: Number(e.target.value) })} /></label>
              <label className="space-y-1 text-xs">Max gap (min)<Input type="number" min={1} value={draft.max_gap_minutes} onChange={(e) => setDraft({ ...draft, max_gap_minutes: Number(e.target.value) })} /></label>
              <label className="space-y-1 text-xs">Max emails / day<Input type="number" min={1} value={draft.daily_limit} onChange={(e) => setDraft({ ...draft, daily_limit: Number(e.target.value) })} /></label>
            </div>
            <p className="-mt-3 text-[11px] text-zinc-500">Tip: To send 100 emails/day across 5 inboxes in an 8h window, set gap to 2–4 min and daily limit to 100.</p>

            <div className="space-y-3 rounded-lg border border-slate-200 p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={draft.auto_follow_up} onChange={(e) => setDraft({ ...draft, auto_follow_up: e.target.checked })} className="accent-indigo-600" />
                Automated 4-Touch Sequence (auto-stops on reply)
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1 text-xs">Touch 2 (days)<Input type="number" min={1} value={draft.follow_up_days} onChange={(e) => setDraft({ ...draft, follow_up_days: Number(e.target.value) })} /></label>
                <label className="space-y-1 text-xs">Touch 3 (days)<Input type="number" min={2} value={draft.touch3_days ?? 7} onChange={(e) => setDraft({ ...draft, touch3_days: Number(e.target.value) })} /></label>
                <label className="space-y-1 text-xs">Touch 4 (days)<Input type="number" min={3} value={draft.touch4_days ?? 14} onChange={(e) => setDraft({ ...draft, touch4_days: Number(e.target.value) })} /></label>
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={draft.auto_research_on_upload} onChange={(e) => setDraft({ ...draft, auto_research_on_upload: e.target.checked })} className="accent-indigo-600" />
                Auto-research leads automatically after CSV upload
              </label>
            </div>

            <div className="space-y-3 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
              <p className="text-xs font-semibold text-indigo-900">Reply Forwarding &amp; Instant Alerts</p>
              <label className="block space-y-1 text-xs">
                Reply Forward Email (Zoho / Master Inbox)
                <Input
                  type="email"
                  value={draft.reply_forward_email ?? "contact@samarthkandekar.me"}
                  onChange={(e) => setDraft({ ...draft, reply_forward_email: e.target.value })}
                  placeholder="contact@samarthkandekar.me"
                />
                <span className="block text-[11px] text-slate-500">
                  Every prospect reply (except OOO) is automatically forwarded here via SMTP with Reply-To set to the prospect.
                </span>
              </label>
              <label className="block space-y-1 text-xs">
                Slack / Discord Webhook URL <span className="text-slate-400">(optional)</span>
                <Input type="url" value={draft.alert_webhook_url ?? ""} onChange={(e) => setDraft({ ...draft, alert_webhook_url: e.target.value })} placeholder="https://hooks.slack.com/services/..." />
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  Telegram Bot Token <span className="text-slate-400">{draft.telegram_bot_configured ? "(saved)" : "(optional)"}</span>
                  <Input type="password" value={draft.telegram_bot_token ?? ""} onChange={(e) => setDraft({ ...draft, telegram_bot_token: e.target.value })} placeholder={draft.telegram_bot_configured ? "••••••" : "123456:ABC..."} />
                </label>
                <label className="space-y-1 text-xs">
                  Telegram Chat ID
                  <Input value={draft.telegram_chat_id ?? ""} onChange={(e) => setDraft({ ...draft, telegram_chat_id: e.target.value })} placeholder="987654321" />
                </label>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" disabled={saving || draft.min_gap_minutes > draft.max_gap_minutes || draft.active_days.length === 0} onClick={() => void save(draft)} className="bg-[#111318] text-white hover:bg-zinc-800">
              {saving ? "Saving…" : "Save settings"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
