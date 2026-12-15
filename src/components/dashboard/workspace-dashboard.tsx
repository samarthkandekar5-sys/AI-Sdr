"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Building2, CheckCircle2, CloudCog, Inbox, Layers3, Mail, Pencil, Plus, Send, ShieldBan, SlidersHorizontal, Upload } from "lucide-react";
import type { Client } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { ClientFormDialog } from "@/components/dashboard/client-form-dialog";
import { CsvUploadDialog } from "@/components/dashboard/csv-upload-dialog";
import { LeadsTable } from "@/components/dashboard/leads-table";
import { DncManagerDialog } from "@/components/dashboard/DncManagerDialog";
import { EmailAccountsSection } from "@/components/dashboard/EmailAccountsSection";
import { CampaignControlBar } from "@/components/dashboard/CampaignControlBar";
import { RepliesInboxSection } from "@/components/dashboard/RepliesInboxSection";
import { CampaignAnalyticsCard, CronSetupDialog, formatMinutesAgo, isCloudCronHealthy } from "@/components/dashboard/CampaignAnalyticsCard";

export function WorkspaceDashboard() {
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [clientDialogOpen, setClientDialogOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [dncOpen, setDncOpen] = useState(false);
  const [cronHelpOpen, setCronHelpOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<"leads" | "inbox" | "campaign">("leads");
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const selectedClient = useMemo(
    () => clients.find((client) => client.id === selectedId) ?? null,
    [clients, selectedId],
  );

  const loadClients = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/api/clients", { cache: "no-store" });
      const result = await readApiResponse<{ clients: Client[] }>(response);
      const nextClients = result.clients as Client[];
      setClients(nextClients);
      setSelectedId((current) => {
        const fromUrl = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("client_id") : null;
        const saved = typeof window !== "undefined" ? window.localStorage.getItem("sdr-client-id") : null;
        const preferred = [current, fromUrl, saved].find((id) => id && nextClients.some((client) => client.id === id));
        return preferred ?? nextClients[0]?.id ?? "";
      });
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Unable to load client workspaces.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const response = await fetch("/api/clients", { cache: "no-store" });
        const result = await readApiResponse<{ clients: Client[] }>(response);
        if (!active) return;
        const nextClients = result.clients as Client[];
        setClients(nextClients);
        setSelectedId((current) => {
          const fromUrl = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("client_id") : null;
          const saved = typeof window !== "undefined" ? window.localStorage.getItem("sdr-client-id") : null;
          const preferred = [current, fromUrl, saved].find((id) => id && nextClients.some((client) => client.id === id));
          return preferred ?? nextClients[0]?.id ?? "";
        });
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : "Unable to load client workspaces.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => { active = false; };
  }, []);

  function selectClient(id: string) {
    setSelectedId(id);
    window.localStorage.setItem("sdr-client-id", id);
    const url = new URL(window.location.href);
    url.searchParams.set("client_id", id);
    window.history.replaceState(null, "", url);
  }

  function clientSaved(client: Client) {
    setClients((current) =>
      current.some((item) => item.id === client.id)
        ? current.map((item) => (item.id === client.id ? client : item))
        : [client, ...current],
    );
    selectClient(client.id);
  }

  function clientDeleted(id: string) {
    setClients((current) => {
      const remaining = current.filter((item) => item.id !== id);
      if (selectedId === id) {
        const nextId = remaining[0]?.id ?? "";
        setSelectedId(nextId);
        if (nextId) window.localStorage.setItem("sdr-client-id", nextId);
        else window.localStorage.removeItem("sdr-client-id");
      }
      return remaining;
    });
  }

  function openCreate() { setEditingClient(null); setClientDialogOpen(true); }
  function openEdit() { if (selectedClient) { setEditingClient(selectedClient); setClientDialogOpen(true); } }

  const isCampaignActive = Boolean(selectedClient?.campaign_config?.is_active);
  const connectedEmailsCount = selectedClient?.sending_config?.accounts?.length ?? 0;
  const cloudCronMissing = Boolean(selectedClient && isCampaignActive && !isCloudCronHealthy(selectedClient));

  useEffect(() => {
    if (!selectedId || !isCampaignActive || activeSection === "campaign") return;
    let active = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/cron/drip-sender", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId: selectedId }),
        });
        if (!res.ok || !active) return;
        const data = await res.json() as { clients?: Array<{ action: string; replies_detected?: number }> };
        const outcome = data.clients?.[0];
        if (outcome && (outcome.action.startsWith("sent_") || (outcome.replies_detected ?? 0) > 0)) {
          const cRes = await fetch(`/api/clients/${selectedId}`, { cache: "no-store" });
          if (cRes.ok && active) {
            const cJson = await cRes.json() as { client?: Client };
            if (cJson.client) {
              setClients((curr) => curr.map((item) => (item.id === cJson.client!.id ? cJson.client! : item)));
            }
          }
        }
      } catch {
        // silent background tick
      }
    };
    const timer = window.setInterval(() => { void tick(); }, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId, isCampaignActive, activeSection]);

  return (
    <div className="min-h-screen bg-[#F9FAFB] text-zinc-900">
      {/* Obsidian Left Rail */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[264px] flex-col border-r border-white/10 bg-[#0B0D11] px-4 py-5 text-zinc-100 lg:flex">
        <div className="mb-6 flex items-center justify-between px-1.5">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-white text-zinc-950 shadow-sm">
              <span className="font-mono text-xs font-bold tracking-tighter">SD</span>
            </div>
            <div>
              <span className="text-sm font-semibold tracking-tight text-white">Signaldesk</span>
              <p className="font-mono text-[10px] text-zinc-500">AI Outbound OS</p>
            </div>
          </div>
          <span className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
            PRO
          </span>
        </div>

        {/* Multi-Client Switcher */}
        <div className="mb-6 rounded-xl border border-white/10 bg-[#13161D] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-400">
              Client ({clients.length})
            </span>
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-blue-400 transition-colors hover:bg-blue-500/10 hover:text-blue-300"
            >
              <Plus className="size-3" />New Client
            </button>
          </div>
          <Select value={selectedId || undefined} onValueChange={(value) => value && selectClient(value)}>
            <SelectTrigger aria-label="Select client workspace" className="h-9 w-full rounded-lg border-white/10 bg-[#0B0D11] text-xs font-medium text-zinc-100 shadow-none">
              <span className="truncate">
                {selectedClient ? `${selectedClient.name} · ${selectedClient.company_name}` : "Choose workspace…"}
              </span>
            </SelectTrigger>
            <SelectContent>
              {clients.map((client) => (
                <SelectItem key={client.id} value={client.id} className="text-xs">
                  {client.name} · {client.company_name}
                </SelectItem>
              ))}
              {!clients.length && <SelectItem value="empty" disabled>No clients yet</SelectItem>}
            </SelectContent>
          </Select>
          {selectedClient && (
            <button
              type="button"
              onClick={openEdit}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              <SlidersHorizontal className="size-3" />Edit Client Brief &amp; ICP
            </button>
          )}
        </div>

        <p className="px-2.5 pb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-zinc-500">Workspace</p>
        <nav className="space-y-1" aria-label="Main navigation">
          <button
            type="button"
            disabled={!selectedClient}
            onClick={() => setActiveSection("leads")}
            className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] transition-all ${
              activeSection === "leads"
                ? "bg-white/10 font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            } disabled:cursor-not-allowed disabled:opacity-40`}
          >
            <Layers3 className="size-4" />Outreach Pipeline
          </button>
          <button
            type="button"
            disabled={!selectedClient}
            onClick={() => setActiveSection("inbox")}
            className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] transition-all ${
              activeSection === "inbox"
                ? "bg-white/10 font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            } disabled:cursor-not-allowed disabled:opacity-40`}
          >
            <Inbox className="size-4" />Replies Unibox
          </button>
          <button
            type="button"
            disabled={!selectedClient}
            onClick={() => setActiveSection("campaign")}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] transition-all ${
              activeSection === "campaign"
                ? "bg-white/10 font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
            } disabled:cursor-not-allowed disabled:opacity-40`}
          >
            <span className="flex items-center gap-2.5">
              <Send className="size-4" />Sending &amp; Domains
            </span>
            <span className={`size-2 rounded-full ${isCampaignActive ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" : "bg-zinc-600"}`} />
          </button>
          <button
            type="button"
            onClick={() => setDncOpen(true)}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] text-zinc-400 transition-all hover:bg-white/5 hover:text-zinc-200"
          >
            <ShieldBan className="size-4" />DNC Blacklist
          </button>
        </nav>

        {selectedClient && (
          <div className="mt-auto rounded-xl border border-white/10 bg-[#13161D] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-zinc-200">{selectedClient.sender_name}</span>
              <span className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                connectedEmailsCount ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
              }`}>
                {connectedEmailsCount ? `${connectedEmailsCount} inbox` : "no inbox"}
              </span>
            </div>
            <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
              {selectedClient.offer_description}
            </p>
          </div>
        )}
      </aside>

      {/* Main Studio Canvas */}
      <main className="lg:pl-[264px]">
        <header className="sticky top-0 z-10 flex min-h-[64px] flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 bg-white/85 px-5 py-3 backdrop-blur-md sm:px-8">
          <div className="flex items-center gap-3">
            {/* Mobile Client Switcher */}
            <div className="flex items-center gap-2 lg:hidden">
              <Select value={selectedId || undefined} onValueChange={(value) => value && selectClient(value)}>
                <SelectTrigger className="h-8 w-[170px] text-xs">
                  <span className="truncate">{selectedClient ? selectedClient.name : "Select client"}</span>
                </SelectTrigger>
                <SelectContent>
                  {clients.map((client) => (
                    <SelectItem key={client.id} value={client.id} className="text-xs">{client.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="icon-sm" variant="outline" onClick={openCreate} aria-label="New client">
                <Plus className="size-3.5" />
              </Button>
            </div>

            <div className="hidden items-center gap-2.5 lg:flex">
              <h1 className="text-[15px] font-semibold tracking-[-0.015em] text-zinc-900">
                {selectedClient ? selectedClient.name : "Workspaces"}
              </h1>
              {selectedClient && (
                <>
                  <span className="text-zinc-300">/</span>
                  <span className="text-xs text-zinc-500">{selectedClient.company_name}</span>
                  <span className={`ml-1 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                    isCampaignActive
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-zinc-200 bg-zinc-100 text-zinc-600"
                  }`}>
                    <span className={`size-1.5 rounded-full ${isCampaignActive ? "bg-emerald-500" : "bg-zinc-400"}`} />
                    {isCampaignActive ? "LIVE" : "PAUSED"}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {selectedClient && (
              <div className="flex rounded-lg border border-zinc-200 bg-zinc-100/70 p-0.5 lg:hidden">
                <button
                  type="button"
                  onClick={() => setActiveSection("leads")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${activeSection === "leads" ? "bg-white text-zinc-900 shadow-xs" : "text-zinc-500"}`}
                >
                  Pipeline
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSection("inbox")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${activeSection === "inbox" ? "bg-white text-zinc-900 shadow-xs" : "text-zinc-500"}`}
                >
                  Replies
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSection("campaign")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${activeSection === "campaign" ? "bg-white text-zinc-900 shadow-xs" : "text-zinc-500"}`}
                >
                  Sending
                </button>
              </div>
            )}

            <Button
              disabled={!selectedClient}
              onClick={() => setUploadOpen(true)}
              className="h-9 gap-2 rounded-lg bg-[#111318] px-4 text-xs font-semibold text-white shadow-xs hover:bg-zinc-800"
            >
              <Upload className="size-3.5" />Add Leads
            </Button>
          </div>
        </header>

        <div className="mx-auto max-w-[1320px] space-y-5 px-5 py-6 sm:px-8">
          {loadError ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-white p-5">
              <div>
                <p className="text-sm font-semibold text-rose-700">Couldn’t load workspaces</p>
                <p className="mt-1 text-xs text-zinc-500">{loadError}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadClients()}>Retry</Button>
            </div>
          ) : loading ? (
            <div className="rounded-xl border border-zinc-200/80 bg-white p-12 text-center text-xs text-zinc-500">
              Loading outbound studio…
            </div>
          ) : !clients.length ? (
            <div className="flex flex-col items-center rounded-2xl border border-zinc-200/80 bg-white px-6 py-16 text-center shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <span className="mb-4 flex size-12 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-800">
                <Building2 className="size-5" />
              </span>
              <h2 className="text-base font-semibold tracking-tight text-zinc-900">Launch your first client workspace</h2>
              <p className="mt-2 max-w-md text-xs leading-relaxed text-zinc-500">
                Define your client’s offer, ICP pain points, and writing voice. Signaldesk keeps every client’s research, inbox pool, and outreach isolated.
              </p>
              <Button onClick={openCreate} className="mt-6 gap-2 rounded-lg bg-[#111318] px-5 text-xs font-semibold text-white hover:bg-zinc-800">
                <Plus className="size-4" />Create Client Workspace
              </Button>
            </div>
          ) : selectedClient ? (
            <>
              {cloudCronMissing && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50/90 px-4 py-3 text-xs text-amber-950">
                  <div className="flex items-center gap-2.5">
                    <AlertTriangle className="size-4 shrink-0 text-amber-600" />
                    <span>
                      <strong>Cloud Cron Not Detected</strong> (Last cloud ping: {formatMinutesAgo(selectedClient.campaign_config?.last_cloud_cron_at)}). If you close your laptop right now, automated sending will stop until your 2-min cloud trigger is active.
                    </span>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setCronHelpOpen(true)} className="h-7 gap-1.5 border-amber-300 bg-white text-xs font-medium text-amber-950 hover:bg-amber-100">
                    <CloudCog className="size-3.5" />Fix 24/7 Cloud Cron
                  </Button>
                </div>
              )}
              {activeSection === "campaign" ? (
                <div className="space-y-5">
                  <CampaignControlBar client={selectedClient} onSaved={clientSaved} />
                  <CampaignAnalyticsCard client={selectedClient} />
                  <EmailAccountsSection client={selectedClient} onClientUpdated={clientSaved} />
                </div>
              ) : activeSection === "inbox" ? (
                <RepliesInboxSection client={selectedClient} />
              ) : (
                <div className="space-y-5">
                  {/* Compact Studio Readiness & Context Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="size-3" />BRIEF ACTIVE
                      </span>
                      <p className="truncate text-xs text-zinc-600">
                        <span className="font-medium text-zinc-900">Targeting:</span> {selectedClient.offer_description}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={openEdit} className="h-7 gap-1 text-xs text-zinc-600 hover:text-zinc-900">
                        <Pencil className="size-3" />Edit Brief
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setActiveSection("campaign")}
                        className={`h-7 gap-1.5 text-xs ${
                          connectedEmailsCount === 0 ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100" : ""
                        }`}
                      >
                        <Mail className="size-3" />
                        {connectedEmailsCount ? `${connectedEmailsCount} Inbox Connected` : "Connect Sending Inbox"}
                      </Button>
                    </div>
                  </div>

                  <LeadsTable key={selectedClient.id} clientId={selectedClient.id} refreshToken={refreshToken} />
                </div>
              )}
              <CronSetupDialog open={cronHelpOpen} onOpenChange={setCronHelpOpen} client={selectedClient} />
            </>
          ) : null}
        </div>
      </main>

      <ClientFormDialog
        key={`${editingClient?.id ?? "new"}-${clientDialogOpen}`}
        open={clientDialogOpen}
        onOpenChange={setClientDialogOpen}
        client={editingClient}
        onSaved={clientSaved}
        onDeleted={clientDeleted}
      />
      <DncManagerDialog open={dncOpen} onOpenChange={setDncOpen} />
      {selectedClient && (
        <CsvUploadDialog
          key={selectedClient.id}
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          clientId={selectedClient.id}
          clientName={selectedClient.name}
          autoResearchDefault={selectedClient.campaign_config?.auto_research_on_upload ?? true}
          onUploaded={() => setRefreshToken((value) => value + 1)}
        />
      )}
    </div>
  );
}
