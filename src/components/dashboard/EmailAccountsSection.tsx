"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Gauge, LoaderCircle, Mail, Plus, Radio, RefreshCw, Send, ShieldCheck, Unplug } from "lucide-react";
import { toast } from "sonner";
import type { Client, GmailAccount } from "@/lib/supabase/types";
import { createClient } from "@/lib/supabase/client";
import {
  getAccountDailyLimit,
  getAccountSentToday,
  getLocalDateString,
} from "@/lib/email/account-stats";
import { readApiResponse } from "@/lib/api-response";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ConnectGmailDialog } from "@/components/dashboard/ConnectGmailDialog";

type DomainHealth = {
  domain: string;
  is_free_gmail: boolean;
  mx: boolean;
  spf: { ok: boolean; record?: string };
  dmarc: { ok: boolean; policy?: string; record?: string };
  dkim: { ok: boolean; selector?: string };
  score: number;
};

export function EmailAccountsSection({ client, onClientUpdated }: { client: Client; onClientUpdated: (client: Client) => void }) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [savingLimitId, setSavingLimitId] = useState<string | null>(null);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [now, setNow] = useState<Date>(() => new Date());
  const [health, setHealth] = useState<DomainHealth[]>([]);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const accounts = client.sending_config?.accounts ?? [];
  const timezone = client.campaign_config?.timezone || "America/New_York";
  const localDate = getLocalDateString(timezone, now);

  const onClientUpdatedRef = useRef(onClientUpdated);
  useEffect(() => {
    onClientUpdatedRef.current = onClientUpdated;
  }, [onClientUpdated]);

  useEffect(() => {
    let active = true;

    async function syncClientCounts() {
      try {
        const response = await fetch(`/api/clients/${client.id}`, { cache: "no-store" });
        const result = await readApiResponse<{ client: Client }>(response);
        if (active) {
          setNow(new Date());
          onClientUpdatedRef.current(result.client);
        }
      } catch {
        // Silent fallback when background refresh is interrupted.
      }
    }

    const supabase = createClient();
    const channel = supabase
      .channel(`client-sending-${client.id}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "clients", filter: `id=eq.${client.id}` },
        () => {
          void syncClientCounts();
        },
      )
      .subscribe();

    const intervalId = setInterval(() => {
      if (active) setNow(new Date());
      void syncClientCounts();
    }, 15_000);

    return () => {
      active = false;
      clearInterval(intervalId);
      void supabase.removeChannel(channel);
    };
  }, [client.id]);

  async function saveDailyLimit(account: GmailAccount) {
    const rawValue = limitDrafts[account.id] ?? String(getAccountDailyLimit(account));
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
      toast.error("Daily limit must be a whole number between 1 and 500 emails/day.");
      return;
    }

    setSavingLimitId(account.id);
    try {
      const response = await fetch(`/api/clients/${client.id}/gmail`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: account.id, daily_limit: parsed }),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onClientUpdated(result.client);
      setLimitDrafts((prev) => {
        const next = { ...prev };
        delete next[account.id];
        return next;
      });
      toast.success(`Daily limit for ${account.email} set to ${parsed}/day.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update inbox daily limit.");
    } finally {
      setSavingLimitId(null);
    }
  }

  async function refreshHealth() {
    if (!accounts.length) { setHealth([]); return; }
    setCheckingHealth(true);
    try {
      const response = await fetch(`/api/clients/${client.id}/health`, { cache: "no-store" });
      const result = await readApiResponse<{ domains: DomainHealth[] }>(response);
      setHealth(result.domains);
    } catch {
      // silent fallback
    } finally {
      setCheckingHealth(false);
    }
  }

  useEffect(() => {
    if (!accounts.length) return;
    let active = true;
    async function load() {
      try {
        const response = await fetch(`/api/clients/${client.id}/health`, { cache: "no-store" });
        const result = await readApiResponse<{ domains: DomainHealth[] }>(response);
        if (active) setHealth(result.domains);
      } catch {
        // ignore DNS health check errors
      }
    }
    void load();
    return () => { active = false; };
  }, [client.id, accounts.length]);

  async function sendTest(account: GmailAccount) {
    setTestingId(account.id);
    try {
      const response = await fetch(`/api/clients/${client.id}/gmail`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: account.id }),
      });
      await readApiResponse<{ ok: true }>(response);
      toast.success(`Live test email sent to ${account.email}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gmail test email failed.");
    } finally {
      setTestingId(null);
    }
  }

  async function disconnect(account: GmailAccount) {
    setRemovingId(account.id);
    try {
      const response = await fetch(`/api/clients/${client.id}/gmail`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: account.id }),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onClientUpdated(result.client);
      toast.success(`${account.email} disconnected.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not disconnect Gmail.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <Card className="rounded-xl border-zinc-200/80 bg-white py-0 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-800">
              <Mail className="size-5" />
            </span>
            <div>
              <CardTitle className="text-sm font-semibold tracking-tight">Sending Mailboxes</CardTitle>
              <CardDescription className="mt-0.5 text-xs text-zinc-500">
                Verified Gmail, Google Workspace, &amp; Secondary Domain SMTP senders for {client.name}. Multiple accounts rotate automatically.
              </CardDescription>
            </div>
          </div>
          <Button onClick={() => setConnectOpen(true)} className="h-9 gap-2 rounded-lg bg-[#111318] px-4 text-xs font-semibold text-white hover:bg-zinc-800">
            <Plus className="size-4" />Connect Email Account
          </Button>
        </CardHeader>
        <CardContent className="p-5">
          {accounts.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 px-5 py-12 text-center">
              <span className="mb-3 flex size-11 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-xs">
                <Mail className="size-5" />
              </span>
              <h3 className="text-sm font-semibold text-zinc-900">No email account connected yet</h3>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-500">
                Connect Gmail or any secondary domain (Workspace, Zoho, Outlook, Hostinger, Custom SMTP). Every account is verified live before saving.
              </p>
              <Button onClick={() => setConnectOpen(true)} className="mt-4 h-9 gap-2 rounded-lg bg-[#111318] px-4 text-xs font-semibold text-white hover:bg-zinc-800">
                <Plus className="size-4" />Connect Email Account
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200/70 bg-blue-50/60 px-3.5 py-2.5 text-xs text-blue-950">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                    <Radio className="size-3 animate-pulse" />Live Counters
                  </span>
                  <span>
                    {accounts.length > 1
                      ? <>Auto-rotation active across <strong>{accounts.length}</strong> inboxes · follow-ups locked to original sender.</>
                      : <>Per-inbox daily send cap enforced before every campaign email.</>}
                  </span>
                </div>
                <div className="flex items-center gap-3 font-medium tabular-nums text-blue-900">
                  <span>
                    Today: <strong>{accounts.reduce((sum, acc) => sum + getAccountSentToday(acc, localDate), 0)}</strong> /{" "}
                    {accounts.reduce((sum, acc) => sum + getAccountDailyLimit(acc), 0)}
                  </span>
                  <span className="text-blue-700">
                    All-time: <strong>{accounts.reduce((sum, acc) => sum + (acc.total_sent_count ?? 0), 0)}</strong>
                  </span>
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {accounts.map((account) => {
                  const active = client.sending_config.active_account_id === account.id;
                  const isSmtp = account.account_type === "smtp";
                  const dailyLimit = getAccountDailyLimit(account);
                  const sentToday = getAccountSentToday(account, localDate);
                  const totalSent = account.total_sent_count ?? 0;
                  const progressPct = Math.min(100, Math.round((sentToday / Math.max(1, dailyLimit)) * 100));
                  const limitReached = sentToday >= dailyLimit;
                  const draftValue = limitDrafts[account.id] ?? String(dailyLimit);
                  const isDirty = draftValue.trim() !== String(dailyLimit);
                  return (
                    <div key={account.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-sm font-semibold text-slate-900">{account.name}</p>
                            <Badge variant="outline" className="text-[10px] text-slate-500">
                              {isSmtp ? `SMTP · ${account.smtp_host}` : "Gmail"}
                            </Badge>
                          </div>
                          <p className="mt-1 truncate text-sm text-slate-600">{account.email}</p>
                        </div>
                        <Badge className="shrink-0 gap-1 border-emerald-200 bg-emerald-50 text-[10px] text-emerald-700">
                          <CheckCircle2 className="size-3" />Verified
                        </Badge>
                      </div>

                      <div className="mt-3 space-y-2.5 rounded-lg border border-slate-100 bg-slate-50/80 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-600">Sent today:</span>
                            <span className={`font-semibold tabular-nums ${limitReached ? "text-rose-700" : "text-slate-900"}`}>
                              {sentToday} / {dailyLimit}
                            </span>
                            {limitReached && (
                              <Badge className="border-rose-200 bg-rose-50 px-1.5 py-0 text-[10px] text-rose-700">
                                Limit reached
                              </Badge>
                            )}
                          </div>
                          <span className="text-[11px] font-medium tabular-nums text-slate-500">
                            Total sent: <strong className="text-slate-800">{totalSent}</strong>
                          </span>
                        </div>

                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${limitReached ? "bg-rose-500" : progressPct >= 80 ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <label htmlFor={`limit-${account.id}`} className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                            <Gauge className="size-3.5 text-slate-400" />
                            Daily send limit
                          </label>
                          <div className="flex items-center gap-1.5">
                            <Input
                              id={`limit-${account.id}`}
                              type="number"
                              min={1}
                              max={500}
                              value={draftValue}
                              disabled={savingLimitId === account.id}
                              onChange={(event) => {
                                const val = event.target.value;
                                setLimitDrafts((prev) => ({ ...prev, [account.id]: val }));
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void saveDailyLimit(account);
                                }
                              }}
                              className="h-7 w-18 bg-white px-2 text-xs font-medium tabular-nums"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant={isDirty ? "default" : "outline"}
                              disabled={savingLimitId === account.id || (!isDirty && Number(draftValue) === dailyLimit)}
                              onClick={() => void saveDailyLimit(account)}
                              className={`h-7 px-2.5 text-[11px] font-medium ${isDirty ? "bg-[#111318] text-white hover:bg-zinc-800" : ""}`}
                            >
                              {savingLimitId === account.id ? <LoaderCircle className="size-3 animate-spin" /> : "Set Limit"}
                            </Button>
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-slate-500">
                          {accounts.length > 1 ? (active ? "Last used in rotation" : "In rotation pool") : active ? "Active sender" : "Verified mailbox"}
                        </p>
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" disabled={testingId !== null || removingId !== null} onClick={() => void sendTest(account)} className="h-8 gap-1.5 text-xs">
                            {testingId === account.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                            Send Test
                          </Button>
                          <Button size="sm" variant="ghost" disabled={testingId !== null || removingId !== null} onClick={() => void disconnect(account)} className="h-8 gap-1.5 text-xs text-rose-700 hover:bg-rose-50">
                            {removingId === account.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Unplug className="size-3.5" />}
                            Disconnect
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {accounts.length > 0 && (
        <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
          <CardHeader className="flex flex-row items-center justify-between border-b border-slate-100 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-emerald-600" />
              <CardTitle className="text-sm font-semibold">Live DNS Deliverability Audit (SPF · DKIM · DMARC)</CardTitle>
            </div>
            <Button variant="outline" size="sm" disabled={checkingHealth} onClick={() => void refreshHealth()} className="h-7 gap-1.5 text-xs">
              <RefreshCw className={`size-3 ${checkingHealth ? "animate-spin" : ""}`} />
              Re-check DNS
            </Button>
          </CardHeader>
          <CardContent className="grid gap-3 p-4 md:grid-cols-2">
            {health.map((item) => (
              <div key={item.domain} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">{item.domain}</span>
                  <Badge variant="outline" className={item.score >= 75 ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>
                    Score {item.score}/100
                  </Badge>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <Badge variant="outline" className={item.mx ? "border-emerald-200 bg-white text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                    MX {item.mx ? "✓" : "✕"}
                  </Badge>
                  <Badge variant="outline" className={item.spf.ok ? "border-emerald-200 bg-white text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                    SPF {item.spf.ok ? "✓" : "Missing"}
                  </Badge>
                  <Badge variant="outline" className={item.dkim.ok ? "border-emerald-200 bg-white text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>
                    DKIM {item.dkim.ok ? `✓ (${item.dkim.selector})` : "Check host"}
                  </Badge>
                  <Badge variant="outline" className={item.dmarc.ok ? "border-emerald-200 bg-white text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                    DMARC {item.dmarc.ok ? `✓ (${item.dmarc.policy || "set"})` : "Missing"}
                  </Badge>
                </div>
              </div>
            ))}
            {!health.length && <p className="text-xs text-slate-400">Checking domain DNS records…</p>}
          </CardContent>
        </Card>
      )}

      <ConnectGmailDialog open={connectOpen} onOpenChange={setConnectOpen} client={client} onConnected={onClientUpdated} />
    </div>
  );
}
