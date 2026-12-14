"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle, LockKeyhole } from "lucide-react";
import { readApiResponse } from "@/lib/api-response";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      await readApiResponse<{ authenticated: boolean }>(response);
      router.push("/");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#0B0D11] px-4 text-zinc-100">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(37,99,235,0.14),transparent_60%)]" />
      <div className="relative w-full max-w-[380px] rounded-2xl border border-white/10 bg-[#12151C] p-7 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-xl bg-white text-zinc-950 shadow-sm">
            <span className="font-mono text-sm font-bold tracking-tighter">SD</span>
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-white">Signaldesk</h1>
            <p className="font-mono text-[11px] text-zinc-400">Outbound Command OS</p>
          </div>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300" htmlFor="password">
              Workspace Access Key
            </label>
            <div className="relative">
              <LockKeyhole className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-zinc-500" />
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Enter access password"
                required
                className="h-10 border-white/10 bg-white/5 pl-9 text-sm text-white placeholder:text-zinc-500 focus-visible:border-white/30 focus-visible:ring-white/10"
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <Button
            type="submit"
            disabled={loading || !password}
            className="h-10 w-full gap-2 rounded-lg bg-white text-sm font-semibold text-zinc-950 hover:bg-zinc-200"
          >
            {loading ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <>
                Enter Studio <ArrowRight className="size-4" />
              </>
            )}
          </Button>
        </form>
      </div>
    </main>
  );
}
