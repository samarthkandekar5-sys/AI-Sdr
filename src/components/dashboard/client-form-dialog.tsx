"use client";

import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Client } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type FormValues = {
  name: string;
  company_name: string;
  sender_name: string;
  offer_description: string;
  icp_pain_points: string;
  case_studies: string;
  tone_guidelines: string;
};

const emptyForm: FormValues = {
  name: "", company_name: "", sender_name: "", offer_description: "", icp_pain_points: "", case_studies: "", tone_guidelines: "",
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client | null;
  onSaved: (client: Client) => void;
  onDeleted?: (id: string) => void;
};

export function ClientFormDialog({ open, onOpenChange, client, onSaved, onDeleted }: Props) {
  const [values, setValues] = useState<FormValues>(() =>
    client
      ? {
          name: client.name,
          company_name: client.company_name,
          sender_name: client.sender_name,
          offer_description: client.offer_description,
          icp_pain_points: client.icp_pain_points,
          case_studies: client.case_studies ?? "",
          tone_guidelines: client.tone_guidelines ?? "",
        }
      : emptyForm,
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  function update(field: keyof FormValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    try {
      const response = await fetch(client ? `/api/clients/${client.id}` : "/api/clients", {
        method: client ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onSaved(result.client);
      onOpenChange(false);
      toast.success(client ? "Client context updated." : "Client workspace created.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save client.");
    } finally {
      setSaving(false);
    }
  }

  async function removeClient() {
    if (!client) return;
    if (!window.confirm(`Delete "${client.name}" and all of its leads? This cannot be undone.`)) return;
    setDeleting(true);
    try {
      const response = await fetch(`/api/clients/${client.id}`, { method: "DELETE" });
      await readApiResponse<{ deleted: boolean }>(response);
      onDeleted?.(client.id);
      onOpenChange(false);
      toast.success(`Deleted ${client.name}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete client.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{client ? "Edit client context" : "Add a new client"}</DialogTitle>
          <DialogDescription>
            {client
              ? "The AI Researcher and Copywriter use this context for every lead in this workspace."
              : "Set up your client’s company details, what they sell, and who they target. You can manage multiple clients independently."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium">
              Workspace name
              <Input required value={values.name} onChange={(event) => update("name", event.target.value)} placeholder="Acme SaaS Outreach" />
            </label>
            <label className="space-y-1.5 text-xs font-medium">
              Client company name
              <Input required value={values.company_name} onChange={(event) => update("company_name", event.target.value)} placeholder="Acme Inc." />
            </label>
            <label className="space-y-1.5 text-xs font-medium sm:col-span-2">
              Email sign-off / sender name
              <Input required value={values.sender_name} onChange={(event) => update("sender_name", event.target.value)} placeholder="Samarth" />
            </label>
          </div>
          <label className="block space-y-1.5 text-xs font-medium">
            What does this client offer? <span className="font-normal text-slate-400">(drives AI research queries &amp; pitch)</span>
            <Textarea required rows={3} value={values.offer_description} onChange={(event) => update("offer_description", event.target.value)} placeholder="e.g., We help B2B SaaS teams cut AWS cloud spend by 30% using automated Kubernetes rightsizing." />
          </label>
          <label className="block space-y-1.5 text-xs font-medium">
            Target ICP &amp; pain points <span className="font-normal text-slate-400">(what problems should AI look for?)</span>
            <Textarea required rows={3} value={values.icp_pain_points} onChange={(event) => update("icp_pain_points", event.target.value)} placeholder="e.g., VP Engineering / CTOs at Series A-C startups struggling with unpredictable cloud bills and DevOps bottlenecks." />
          </label>
          <label className="block space-y-1.5 text-xs font-medium">
            Case studies / proof <span className="font-normal text-slate-400">(optional — only referenced if provided)</span>
            <Textarea rows={2} value={values.case_studies} onChange={(event) => update("case_studies", event.target.value)} placeholder="e.g., Helped FinFlow save $18k/mo in 14 days." />
          </label>
          <label className="block space-y-1.5 text-xs font-medium">
            Writing style &amp; tone <span className="font-normal text-slate-400">(optional)</span>
            <Textarea rows={2} value={values.tone_guidelines} onChange={(event) => update("tone_guidelines", event.target.value)} placeholder="e.g., Short, casual, founder-to-founder, zero buzzwords." />
          </label>
          <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
            <div>
              {client && (
                <Button type="button" variant="ghost" disabled={deleting || saving} onClick={() => void removeClient()} className="gap-1.5 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700">
                  <Trash2 className="size-3.5" />{deleting ? "Deleting…" : "Delete Client"}
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={saving || deleting} className="bg-[#111318] text-white hover:bg-zinc-800">
                {saving ? "Saving…" : client ? "Save Context" : "Create Client"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
