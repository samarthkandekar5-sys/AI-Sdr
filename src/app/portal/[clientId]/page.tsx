"use client";

import { Suspense, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { CheckCircle2, Mail, ShieldCheck, Sparkles, TrendingUp, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type PortalData = {
  client: {
    name: string;
    company_name: string;
    sender_name: string;
    is_active: boolean;
    timezone: string;
    daily_limit: number;
    connected_inboxes: number;
  };
  metrics: {
    total_leads: number;
    researched: number;
    queued: number;
    sent: number;
    replies: number;
    positive_replies: number;
  };
  domain_health: Array<{
    domain: string;
    mx: boolean;
    spf: { ok: boolean };
    dmarc: { ok: boolean; policy?: string };
    dkim: { ok: boolean };
    score: number;
  }>;
  recent_activity: Array<{
    id: string;
    prospect: string;
    company: string;
    role: string;
    confidence: number | null;
    status: string;
    sent_at: string | null;
    reply_snippet?: string;
  }>;
};

function statusLabel(status: string) {
  if (status === "replied_positive") return "Replied · Interested";
  if (status === "replied_objection") return "Replied · Objection";
  if (status === "replied_ooo") return "Out of Office";
  if (status === "replied_unsubscribe") return "Unsubscribed";
  if (status.startsWith("replied_")) return "Replied";
  return status.replaceAll("_", " ").replace(/\b\w/g, (l) => l.toUpperCase());
}

function ClientPortalContent() {
  const params = useParams<{ clientId: string }>();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [data, setData] = useState<PortalData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch(`/api/portal/${encodeURIComponent(params.clientId)}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Unable to load client portal.");
        if (active) setData(json as PortalData);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Unable to load portal.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [params.clientId, token]);

  if (loading) {
    return <main className="flex min-h-screen items-center justify-center bg-[#f8fafc] text-sm text-slate-500">Loading live campaign report…</main>;
  }

  if (error || !data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f8fafc] px-4">
        <Card className="w-full max-w-md border-rose-200 shadow-none">
          <CardContent className="p-6 text-center">
            <p className="text-sm font-semibold text-rose-700">Portal Unavailable</p>
            <p className="mt-1 text-xs text-slate-500">{error || "Check your portal link."}</p>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F9FAFB] px-4 py-8 text-zinc-900 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="flex items-center gap-3.5">
            <span className="flex size-10 items-center justify-center rounded-xl bg-[#0B0D11] font-mono text-sm font-bold text-white">
              SD
            </span>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-zinc-900">{data.client.company_name} — Live Outbound Portal</h1>
              <p className="font-mono text-[11px] text-zinc-500">
                Sender: {data.client.sender_name} · {data.client.connected_inboxes} inbox(es) · {data.client.timezone}
              </p>
            </div>
          </div>
          <Badge variant="outline" className={data.client.is_active ? "border-emerald-200 bg-emerald-50 font-mono text-[10px] text-emerald-700" : "border-zinc-200 bg-zinc-100 font-mono text-[10px] text-zinc-600"}>
            {data.client.is_active ? "● CAMPAIGN LIVE" : "PAUSED"}
          </Badge>
        </header>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><Users className="size-3.5" />Leads</p>
              <p className="mt-1.5 text-2xl font-semibold">{data.metrics.total_leads}</p>
            </CardContent>
          </Card>
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><Sparkles className="size-3.5" />Researched</p>
              <p className="mt-1.5 text-2xl font-semibold text-indigo-600">{data.metrics.researched}</p>
            </CardContent>
          </Card>
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><Mail className="size-3.5" />Sent</p>
              <p className="mt-1.5 text-2xl font-semibold text-violet-600">{data.metrics.sent}</p>
            </CardContent>
          </Card>
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><TrendingUp className="size-3.5" />Replies</p>
              <p className="mt-1.5 text-2xl font-semibold text-amber-600">{data.metrics.replies}</p>
            </CardContent>
          </Card>
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardContent className="p-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><CheckCircle2 className="size-3.5" />Positive</p>
              <p className="mt-1.5 text-2xl font-semibold text-emerald-600">{data.metrics.positive_replies}</p>
            </CardContent>
          </Card>
        </div>

        {data.domain_health.length > 0 && (
          <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
            <CardHeader className="border-b border-slate-100 px-5 py-3.5">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="size-4 text-emerald-600" />Sending Domain Authentication Health
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 p-4 sm:grid-cols-2">
              {data.domain_health.map((d) => (
                <div key={d.domain} className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-800">{d.domain}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className={d.spf.ok ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                      SPF {d.spf.ok ? "✓" : "✕"}
                    </Badge>
                    <Badge variant="outline" className={d.dkim.ok ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>
                      DKIM {d.dkim.ok ? "✓" : "?"}
                    </Badge>
                    <Badge variant="outline" className={d.dmarc.ok ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"}>
                      DMARC {d.dmarc.ok ? "✓" : "✕"}
                    </Badge>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <Card className="rounded-xl border-slate-200/80 py-0 shadow-none">
          <CardHeader className="border-b border-slate-100 px-5 py-3.5">
            <CardTitle className="text-sm font-semibold">Recent Prospect Activity</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="px-5 py-3">Prospect</th>
                    <th className="px-4 py-3">Company</th>
                    <th className="px-4 py-3">Research Score</th>
                    <th className="px-5 py-3 text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent_activity.map((item) => (
                    <tr key={item.id} className="border-b border-slate-100 last:border-0">
                      <td className="px-5 py-3">
                        <p className="font-medium text-slate-800">{item.prospect}</p>
                        <p className="text-[11px] text-slate-400">{item.role}</p>
                        {item.reply_snippet && <p className="mt-1 text-[11px] text-emerald-700">“{item.reply_snippet}”</p>}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{item.company}</td>
                      <td className="px-4 py-3">{item.confidence != null ? `${item.confidence}/10` : "—"}</td>
                      <td className="px-5 py-3 text-right">
                        <Badge variant="secondary" className={item.status === "replied_positive" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}>
                          {statusLabel(item.status)}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                  {!data.recent_activity.length && (
                    <tr><td colSpan={4} className="px-5 py-8 text-center text-slate-400">No leads added yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

export default function ClientPortalPage() {
  return (
    <Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-[#f8fafc] text-sm text-slate-500">Loading live campaign report…</main>}>
      <ClientPortalContent />
    </Suspense>
  );
}
