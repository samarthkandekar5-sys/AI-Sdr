"use client";

import { useState, type FormEvent } from "react";
import { LoaderCircle, Mail, Server } from "lucide-react";
import { toast } from "sonner";
import type { Client } from "@/lib/supabase/types";
import { readApiResponse } from "@/lib/api-response";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type SmtpPreset = {
  id: string;
  label: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
};

const SMTP_PRESETS: SmtpPreset[] = [
  { id: "workspace", label: "Google Workspace", smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.gmail.com", imap_port: 993 },
  { id: "zoho", label: "Zoho Mail", smtp_host: "smtp.zoho.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.zoho.com", imap_port: 993 },
  { id: "outlook", label: "Outlook / M365", smtp_host: "smtp.office365.com", smtp_port: 587, smtp_secure: false, imap_host: "outlook.office365.com", imap_port: 993 },
  { id: "hostinger", label: "Hostinger", smtp_host: "smtp.hostinger.com", smtp_port: 465, smtp_secure: true, imap_host: "imap.hostinger.com", imap_port: 993 },
  { id: "privateemail", label: "Namecheap", smtp_host: "mail.privateemail.com", smtp_port: 465, smtp_secure: true, imap_host: "mail.privateemail.com", imap_port: 993 },
  { id: "custom", label: "Custom SMTP", smtp_host: "", smtp_port: 465, smtp_secure: true, imap_host: "", imap_port: 993 },
];

export function ConnectGmailDialog({
  open,
  onOpenChange,
  client,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: Client;
  onConnected: (client: Client) => void;
}) {
  const [tab, setTab] = useState<"gmail" | "smtp">("gmail");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [appPassword, setAppPassword] = useState("");

  const [presetId, setPresetId] = useState("workspace");
  const [smtpHost, setSmtpHost] = useState("smtp.gmail.com");
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [imapHost, setImapHost] = useState("imap.gmail.com");
  const [imapPort, setImapPort] = useState(993);

  const [error, setError] = useState("");
  const [verifying, setVerifying] = useState(false);

  function resetAll() {
    setName("");
    setEmail("");
    setAppPassword("");
    setSmtpUsername("");
    setSmtpPassword("");
    setError("");
  }

  function handleOpenChange(next: boolean) {
    if (!next) resetAll();
    onOpenChange(next);
  }

  function applyPreset(preset: SmtpPreset) {
    setPresetId(preset.id);
    setSmtpHost(preset.smtp_host);
    setSmtpPort(preset.smtp_port);
    setSmtpSecure(preset.smtp_secure);
    setImapHost(preset.imap_host);
    setImapPort(preset.imap_port);
    setError("");
  }

  async function submitGmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setVerifying(true);
    setError("");
    try {
      const response = await fetch(`/api/clients/${client.id}/gmail`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_type: "gmail", name, email, app_password: appPassword }),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onConnected(result.client);
      handleOpenChange(false);
      toast.success(`${email.trim()} verified (SMTP + IMAP) and connected to ${client.name}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Google verification failed.");
    } finally {
      setVerifying(false);
    }
  }

  async function submitSmtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setVerifying(true);
    setError("");
    try {
      const response = await fetch(`/api/clients/${client.id}/gmail`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account_type: "smtp",
          name,
          email,
          password: smtpPassword,
          smtp_host: smtpHost,
          smtp_port: Number(smtpPort),
          smtp_secure: smtpSecure,
          smtp_username: smtpUsername,
          imap_host: imapHost,
          imap_port: Number(imapPort),
          imap_secure: true,
        }),
      });
      const result = await readApiResponse<{ client: Client }>(response);
      onConnected(result.client);
      handleOpenChange(false);
      toast.success(`${email.trim()} verified live and connected to ${client.name}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "SMTP/IMAP verification failed.");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect Email Account</DialogTitle>
          <DialogDescription>
            Every account is verified live (SMTP &amp; IMAP login check) before it is saved. Invalid credentials will be rejected.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => { setTab(v as "gmail" | "smtp"); setError(""); }}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="gmail" className="gap-1.5 text-xs"><Mail className="size-3.5" />Gmail App Password</TabsTrigger>
            <TabsTrigger value="smtp" className="gap-1.5 text-xs"><Server className="size-3.5" />Secondary Domain (SMTP)</TabsTrigger>
          </TabsList>

          <TabsContent value="gmail" className="mt-4">
            <form onSubmit={submitGmail} className="space-y-4">
              <label className="block space-y-1.5 text-xs font-medium">
                Sender Name
                <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Samarth at Acme" required maxLength={120} />
              </label>
              <label className="block space-y-1.5 text-xs font-medium">
                Gmail / Google Workspace Email
                <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="e.g. samarth@tryacme.com" required />
              </label>
              <label className="block space-y-1.5 text-xs font-medium">
                16-Character Google App Password
                <Input type="password" autoComplete="new-password" value={appPassword} onChange={(event) => setAppPassword(event.target.value)} placeholder="xxxx xxxx xxxx xxxx" required />
                <span className="block font-normal text-slate-500">From Google 2-Step Verification. Both SMTP &amp; IMAP are verified live.</span>
              </label>
              {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs leading-relaxed text-rose-800">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={verifying} onClick={() => handleOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={verifying || !name.trim() || !email.trim() || !appPassword.trim()} className="bg-[#111318] text-white hover:bg-zinc-800">
                  {verifying ? <><LoaderCircle className="mr-2 size-4 animate-spin" />Verifying SMTP &amp; IMAP…</> : "Verify & Connect"}
                </Button>
              </DialogFooter>
            </form>
          </TabsContent>

          <TabsContent value="smtp" className="mt-4">
            <form onSubmit={submitSmtp} className="space-y-3.5">
              <div>
                <p className="mb-1.5 text-[11px] font-medium text-slate-600">Select provider preset</p>
                <div className="flex flex-wrap gap-1.5">
                  {SMTP_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        presetId === preset.id ? "border-indigo-600 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs font-medium">
                  Sender Name
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex Rivera" required maxLength={120} />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  Domain Email Address
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="alex@tryacme.com" required />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  SMTP Username <span className="font-normal text-slate-400">(if different)</span>
                  <Input value={smtpUsername} onChange={(e) => setSmtpUsername(e.target.value)} placeholder={email || "Same as email"} />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  SMTP / App Password
                  <Input type="password" autoComplete="new-password" value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} placeholder="Mailbox password" required />
                </label>
              </div>

              <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs font-medium sm:col-span-2">
                  SMTP Host
                  <Input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.zoho.com" required />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  SMTP Port
                  <Input
                    type="number"
                    min={1}
                    max={65535}
                    value={smtpPort}
                    onChange={(e) => {
                      const nextPort = Number(e.target.value);
                      setSmtpPort(nextPort);
                      setSmtpSecure(nextPort === 465);
                    }}
                    required
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-600 sm:col-span-3">
                  <input type="checkbox" checked={smtpSecure} onChange={(e) => setSmtpSecure(e.target.checked)} className="accent-indigo-600" />
                  Use implicit SSL/TLS (checked for port 465, unchecked for STARTTLS port 587)
                </label>
              </div>

              <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs font-medium sm:col-span-2">
                  IMAP Host <span className="font-normal text-slate-400">(for reply detection)</span>
                  <Input value={imapHost} onChange={(e) => setImapHost(e.target.value)} placeholder="imap.zoho.com (optional)" />
                </label>
                <label className="space-y-1 text-xs font-medium">
                  IMAP Port
                  <Input type="number" min={1} max={65535} value={imapPort} onChange={(e) => setImapPort(Number(e.target.value))} />
                </label>
              </div>

              {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs leading-relaxed text-rose-800">{error}</p>}

              <DialogFooter>
                <Button type="button" variant="outline" disabled={verifying} onClick={() => handleOpenChange(false)}>Cancel</Button>
                <Button
                  type="submit"
                  disabled={verifying || !name.trim() || !email.trim() || !smtpPassword || !smtpHost.trim()}
                  className="bg-[#111318] text-white hover:bg-zinc-800"
                >
                  {verifying ? <><LoaderCircle className="mr-2 size-4 animate-spin" />Verifying SMTP &amp; IMAP…</> : "Verify & Connect Domain"}
                </Button>
              </DialogFooter>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
