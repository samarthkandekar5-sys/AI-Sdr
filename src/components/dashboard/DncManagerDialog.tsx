"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LoaderCircle, ShieldBan, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { readApiResponse } from "@/lib/api-response";
import type { SuppressionEntry } from "@/lib/supabase/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function DncManagerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [entries, setEntries] = useState<SuppressionEntry[]>([]); const [type, setType] = useState<"email" | "domain">("email"); const [value, setValue] = useState(""); const [loading, setLoading] = useState(false); const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    async function fetchEntries() {
      try {
        const response = await fetch("/api/suppression", { cache: "no-store" });
        const result = await readApiResponse<{ entries: SuppressionEntry[] }>(response);
        if (active) setEntries(result.entries);
      } catch (error) {
        if (active) toast.error(error instanceof Error ? error.message : "Could not load DNC entries.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void fetchEntries();
    return () => { active = false; };
  }, [open]);
  async function add(event: FormEvent) {
    event.preventDefault(); setSaving(true);
    try {
      const response = await fetch("/api/suppression", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, value }) });
      const result = await readApiResponse<{ entry: SuppressionEntry; already_present?: boolean }>(response);
      setEntries((current) => [result.entry, ...current.filter((entry) => entry.id !== result.entry.id)]); setValue(""); toast.success(result.already_present ? "Already on the DNC list." : "Added to the DNC list.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not add DNC entry."); }
    finally { setSaving(false); }
  }
  async function remove(entry: SuppressionEntry) {
    try {
      const response = await fetch("/api/suppression", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: entry.id }) });
      await readApiResponse<{ deleted: boolean }>(response); setEntries((current) => current.filter((item) => item.id !== entry.id)); toast.success("Removed from DNC list.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove entry."); }
  }
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle className="flex items-center gap-2"><ShieldBan className="size-5 text-rose-600" />DNC Blacklist</DialogTitle><DialogDescription>Blocked email addresses and domains are skipped during imports and before research begins.</DialogDescription></DialogHeader>
    <form onSubmit={add} className="flex flex-wrap gap-2"><select className="h-9 rounded-lg border border-input bg-background px-3 text-sm" value={type} onChange={(event) => setType(event.target.value as "email" | "domain")}><option value="email">Email address</option><option value="domain">Entire domain</option></select><Input className="min-w-48 flex-1" value={value} onChange={(event) => setValue(event.target.value)} placeholder={type === "email" ? "person@example.com" : "example.com"} required /><Button disabled={saving} type="submit">{saving ? <LoaderCircle className="size-4 animate-spin" /> : "Add"}</Button></form>
    <div className="max-h-80 space-y-2 overflow-y-auto">{loading ? <p className="py-8 text-center text-sm text-slate-500">Loading blacklist…</p> : !entries.length ? <p className="py-8 text-center text-sm text-slate-500">No suppressed addresses or domains yet.</p> : entries.map((entry) => <div key={entry.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5"><div className="min-w-0"><p className="truncate text-sm font-medium">{entry.value}</p><p className="text-[10px] uppercase tracking-wide text-slate-400">{entry.type}</p></div><Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${entry.value}`} onClick={() => void remove(entry)}><Trash2 className="size-4 text-rose-600" /></Button></div>)}</div>
  </DialogContent></Dialog>;
}
