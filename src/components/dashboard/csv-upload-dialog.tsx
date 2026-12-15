"use client";

import Papa from "papaparse";
import { useRef, useState, type DragEvent, type ChangeEvent, type FormEvent } from "react";
import { FileSpreadsheet, Upload, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { readApiResponse } from "@/lib/api-response";

const targets = [
  { key: "first_name", aliases: ["firstname", "fname", "givenname", "first"], fallbackAliases: ["name", "fullname", "contactname"] },
  { key: "last_name", aliases: ["lastname", "lname", "surname", "familyname", "last"] },
  { key: "email", aliases: ["email", "emailaddress", "workemail", "businessemail", "corporateemail", "primaryemail", "mail"] },
  { key: "company_name", aliases: ["company", "companyname", "organization", "organizationname", "accountname", "businessname", "account"] },
  { key: "company_domain", aliases: ["website", "companywebsite", "domain", "companydomain", "url", "companyurl", "web"] },
  { key: "job_title", aliases: ["title", "jobtitle", "role", "position", "designation", "headline"] },
  { key: "linkedin_url", aliases: ["linkedin", "linkedinurl", "personlinkedinurl", "profileurl", "linkedinprofile"] },
] as const;

type Target = (typeof targets)[number]["key"];
type Mapping = Record<Target, string>;
type CsvRow = Record<string, string>;
type Props = { open: boolean; onOpenChange: (open: boolean) => void; clientId: string; clientName: string; autoResearchDefault?: boolean; onUploaded: () => void };

function normalizedHeader(header: string) {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function autoMap(headers: string[]): Mapping {
  const normalizedHeaders = headers.map((header) => ({ header, normalized: normalizedHeader(header) }));
  const firstName = targets.find((target) => target.key === "first_name");
  return Object.fromEntries(targets.map((target) => {
    const match = normalizedHeaders.find(({ normalized }) => (target.aliases as readonly string[]).includes(normalized));
    const fallback = target.key === "first_name" && !match
      ? normalizedHeaders.find(({ normalized }) => (firstName?.fallbackAliases as readonly string[] | undefined)?.includes(normalized))
      : undefined;
    return [target.key, (match ?? fallback)?.header ?? ""];
  })) as Mapping;
}

export function CsvUploadDialog({ open, onOpenChange, clientId, clientName, autoResearchDefault = true, onUploaded }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"csv" | "single">("csv");
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<CsvRow[]>([]);
  const [mapping, setMapping] = useState<Mapping>(autoMap([]));
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [autoResearch, setAutoResearch] = useState(autoResearchDefault);
  const [skipRoleEmails, setSkipRoleEmails] = useState(true);

  const [singleLead, setSingleLead] = useState({
    email: "", first_name: "", last_name: "", company_name: "", company_domain: "", job_title: "", linkedin_url: "",
  });

  function reset() {
    setFileName("");
    setHeaders([]);
    setRows([]);
    setMapping(autoMap([]));
    setSingleLead({ email: "", first_name: "", last_name: "", company_name: "", company_domain: "", job_title: "", linkedin_url: "" });
  }

  function chooseFile(file?: File) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) { toast.error("Choose a .csv file."); return; }
    Papa.parse<CsvRow>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim(),
      complete: (result) => {
        if (result.errors.length && result.data.length === 0) { toast.error("We couldn't read this CSV file."); return; }
        const columns = result.meta.fields ?? [];
        if (!columns.length) { toast.error("This CSV has no column headers."); return; }
        setFileName(file.name);
        setHeaders(columns);
        setRows(result.data);
        setMapping(autoMap(columns));
      },
      error: () => toast.error("We couldn't read this CSV file."),
    });
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) { chooseFile(event.target.files?.[0]); event.target.value = ""; }
  function handleDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); setDragging(false); chooseFile(event.dataTransfer.files[0]); }

  async function triggerAutoResearch(leadIds?: string[]) {
    toast.success("Leads added! AI research started (1 lead at a time so zero timeouts)…");
    try {
      let targetIds = leadIds;
      if (!targetIds) {
        const listRes = await fetch(`/api/leads?client_id=${encodeURIComponent(clientId)}`, { cache: "no-store" });
        if (listRes.ok) {
          const listData = await listRes.json() as { leads?: Array<{ id: string; status: string }> };
          targetIds = (listData.leads ?? []).filter((l) => l.status === "pending").map((l) => l.id);
        }
      }
      if (!targetIds?.length) return;

      const CHUNK_SIZE = 3;
      let totalReady = 0;
      let totalInsufficient = 0;
      let totalFailed = 0;

      for (let offset = 0; offset < targetIds.length; offset += CHUNK_SIZE) {
        const chunk = targetIds.slice(offset, offset + CHUNK_SIZE);
        try {
          const researchResponse = await fetch("/api/leads/process", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ client_id: clientId, lead_ids: chunk }),
          });
          if (!researchResponse.ok) {
            totalFailed += chunk.length;
          } else {
            const res = await researchResponse.json() as { ready_for_review?: number; insufficient_data?: number; failed?: number };
            totalReady += res.ready_for_review ?? 0;
            totalInsufficient += res.insufficient_data ?? 0;
            totalFailed += res.failed ?? 0;
          }
        } catch {
          totalFailed += chunk.length;
        }
        onUploaded();
      }
      toast.success(`Research done: ${totalReady} ready to review, ${totalInsufficient} insufficient, ${totalFailed} failed.`);
    } catch {
      toast.error("Auto-research could not complete. You can resume remaining leads from the Leads table.");
    }
  }

  async function uploadCsv() {
    if (!mapping.email) { toast.error("Map an email column before importing."); return; }
    setUploading(true);
    try {
      const leads = rows.map((row) => Object.fromEntries(targets.flatMap(({ key }) => mapping[key] ? [[key, row[mapping[key]] ?? ""]] : [])) as Record<string, string>);
      const response = await fetch("/api/leads/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId, leads, skip_role_emails: skipRoleEmails }),
      });
      const result = await readApiResponse<{ inserted: number; duplicates_skipped: number; invalid_skipped: number; suppressed_skipped?: number; role_skipped?: number }>(response);
      onUploaded();
      onOpenChange(false);
      reset();
      if (autoResearch && result.inserted > 0) {
        void triggerAutoResearch();
      } else {
        toast.success(`Imported ${result.inserted} leads (${result.duplicates_skipped} duplicates, ${result.invalid_skipped} invalid, ${result.role_skipped ?? 0} role, ${result.suppressed_skipped ?? 0} suppressed skipped).`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function addSingleLead(event: FormEvent) {
    event.preventDefault();
    if (!singleLead.email.trim()) { toast.error("Email is required."); return; }
    setUploading(true);
    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId, ...singleLead }),
      });
      const result = await readApiResponse<{ lead: { id: string } }>(response);
      onUploaded();
      onOpenChange(false);
      reset();
      if (autoResearch) {
        void triggerAutoResearch([result.lead.id]);
      } else {
        toast.success("Lead added to pipeline.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add lead.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) reset(); onOpenChange(next); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add leads to {clientName}</DialogTitle>
          <DialogDescription>Import a CSV list or quickly add a single prospect for AI research and outreach.</DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "csv" | "single")}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="csv" className="gap-1.5 text-xs"><Upload className="size-3.5" />CSV Bulk Import</TabsTrigger>
            <TabsTrigger value="single" className="gap-1.5 text-xs"><UserPlus className="size-3.5" />Quick Add 1 Lead</TabsTrigger>
          </TabsList>

          <TabsContent value="csv" className="mt-4 space-y-4">
            {!headers.length ? (
              <div
                onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                onClick={() => inputRef.current?.click()}
                className={`flex min-h-44 cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed p-7 text-center transition-colors ${
                  dragging ? "border-indigo-400 bg-indigo-50" : "border-slate-300 bg-slate-50/70 hover:bg-slate-50"
                }`}
              >
                <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={handleInput} />
                <span className="mb-3 flex size-10 items-center justify-center rounded-xl bg-white text-indigo-600 shadow-sm"><Upload className="size-5" /></span>
                <p className="text-sm font-medium">Drop your CSV here or <span className="text-indigo-600">browse files</span></p>
                <p className="mt-1 text-xs text-slate-400">Needs at least an Email column</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <span className="flex min-w-0 items-center gap-2 text-xs">
                    <FileSpreadsheet className="size-4 shrink-0 text-emerald-600" />
                    <span className="truncate font-medium">{fileName}</span>
                    <span className="text-slate-400">· {rows.length} rows</span>
                  </span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove CSV" onClick={reset}><X className="size-4" /></Button>
                </div>
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  {targets.map((target) => (
                    <label key={target.key} className="space-y-1 text-xs font-medium">
                      <span>{target.key}{target.key === "email" && <span className="text-rose-600"> *</span>}</span>
                      <Select value={mapping[target.key] || "__skip"} onValueChange={(value) => setMapping((current) => ({ ...current, [target.key]: value === "__skip" ? "" : value }))}>
                        <SelectTrigger className="h-9 w-full bg-white"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__skip">Skip this field</SelectItem>
                          {headers.map((header) => <SelectItem key={header} value={header}>{header}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <input type="checkbox" checked={skipRoleEmails} onChange={(event) => setSkipRoleEmails(event.target.checked)} className="mt-0.5 accent-indigo-600" />
              <span>
                <span className="font-medium text-slate-800">Skip generic role inboxes (info@, support@, noreply@)</span>
                <span className="mt-0.5 block text-slate-500">Protects sender domain reputation by filtering catch-all/group addresses before import.</span>
              </span>
            </label>

            <label className="flex items-start gap-2 rounded-lg border border-indigo-100 bg-indigo-50/60 p-3 text-xs">
              <input type="checkbox" checked={autoResearch} onChange={(event) => setAutoResearch(event.target.checked)} className="mt-0.5 accent-indigo-600" />
              <span>
                <span className="font-medium text-slate-800">Automatically start AI research after import</span>
                <span className="mt-0.5 block text-slate-500">Runs step-by-step company + role research and drafts human emails immediately.</span>
              </span>
            </label>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              {headers.length > 0 && (
                <Button type="button" disabled={uploading || !mapping.email} onClick={uploadCsv} className="gap-2 bg-[#111318] text-white hover:bg-zinc-800">
                  <Upload className="size-4" />{uploading ? "Importing…" : `Import ${rows.length} leads`}
                </Button>
              )}
            </DialogFooter>
          </TabsContent>

          <TabsContent value="single" className="mt-4">
            <form onSubmit={addSingleLead} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium sm:col-span-2">
                  Work Email <span className="text-rose-600">*</span>
                  <Input type="email" required value={singleLead.email} onChange={(e) => setSingleLead((s) => ({ ...s, email: e.target.value }))} placeholder="alex@acme.com" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  First Name
                  <Input value={singleLead.first_name} onChange={(e) => setSingleLead((s) => ({ ...s, first_name: e.target.value }))} placeholder="Alex" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  Last Name
                  <Input value={singleLead.last_name} onChange={(e) => setSingleLead((s) => ({ ...s, last_name: e.target.value }))} placeholder="Rivera" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  Company Name
                  <Input value={singleLead.company_name} onChange={(e) => setSingleLead((s) => ({ ...s, company_name: e.target.value }))} placeholder="Acme Corp" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  Company Domain
                  <Input value={singleLead.company_domain} onChange={(e) => setSingleLead((s) => ({ ...s, company_domain: e.target.value }))} placeholder="acme.com" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  Job Title
                  <Input value={singleLead.job_title} onChange={(e) => setSingleLead((s) => ({ ...s, job_title: e.target.value }))} placeholder="VP of Engineering" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  LinkedIn URL
                  <Input value={singleLead.linkedin_url} onChange={(e) => setSingleLead((s) => ({ ...s, linkedin_url: e.target.value }))} placeholder="https://linkedin.com/in/..." />
                </label>
              </div>
              <label className="flex items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/60 p-3 text-xs">
                <input type="checkbox" checked={autoResearch} onChange={(event) => setAutoResearch(event.target.checked)} className="accent-indigo-600" />
                <span className="font-medium text-slate-800">Start AI research &amp; draft email immediately</span>
              </label>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={uploading} className="gap-2 bg-[#111318] text-white hover:bg-zinc-800">
                  <UserPlus className="size-4" />{uploading ? "Adding…" : "Add Lead"}
                </Button>
              </DialogFooter>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
