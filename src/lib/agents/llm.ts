import { z } from "zod";
import { fetchWithRetry } from "@/lib/fetch-with-retry";

export type LLMProvider = "gemini" | "groq";

type StructuredLLMOptions<T> = {
  provider: LLMProvider;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  temperature?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  allowFallback?: boolean;
};

type ProviderConfig = { baseUrl: string; apiKey: string; model: string; defaultTemperature: number };
let geminiStartQueue: Promise<void> = Promise.resolve();
let lastGeminiRequestAt = 0;

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function paceGeminiRequest(provider: LLMProvider) {
  if (provider !== "gemini") return;
  const previous = geminiStartQueue;
  let release!: () => void;
  geminiStartQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  const minimumIntervalMs = 1_000;
  const pause = Math.max(0, minimumIntervalMs - (Date.now() - lastGeminiRequestAt));
  if (pause) await wait(pause);
  lastGeminiRequestAt = Date.now();
  release();
}

function hasProviderConfig(provider: LLMProvider): boolean {
  if (provider === "gemini") return Boolean(process.env.GEMINI_API_KEY);
  return Boolean(process.env.GROQ_API_KEY);
}

function getProviderConfig(provider: LLMProvider): ProviderConfig {
  if (provider === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_RESEARCH_MODEL || "gemini-3.5-flash-lite";
    if (!apiKey) throw new Error("GEMINI_API_KEY must be configured.");
    return {
      baseUrl: process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey,
      model,
      defaultTemperature: 0.15,
    };
  }
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_COPYWRITER_MODEL || "openai/gpt-oss-120b";
  if (!apiKey) throw new Error("GROQ_API_KEY must be configured.");
  return {
    baseUrl: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    apiKey,
    model,
    defaultTemperature: 0.65,
  };
}

function validationMessage(error: z.ZodError) {
  return error.issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`).join("; ");
}

function sanitizeStructuredValue(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = { ...(value as Record<string, unknown>) };

  for (const arrayKey of ["verified_facts", "company_facts", "company_source_urls", "recent_signals", "source_urls"]) {
    if (record[arrayKey] === null) record[arrayKey] = [];
    else if (typeof record[arrayKey] === "string") record[arrayKey] = record[arrayKey].trim() ? [record[arrayKey].trim()] : [];
    else if (Array.isArray(record[arrayKey])) {
      record[arrayKey] = (record[arrayKey] as unknown[]).filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((s) => s.trim());
    }
  }

  for (const strKey of ["pain_angle", "personalization_hook", "insufficient_reason", "touch3_body", "touch4_body", "suggested_reply", "critic_feedback"]) {
    if (record[strKey] === null || record[strKey] === undefined) {
      if (strKey in record) record[strKey] = "";
    } else if (typeof record[strKey] !== "string") {
      record[strKey] = String(record[strKey]);
    }
  }

  if (typeof record.snippet === "string" && record.snippet.length > 400) {
    record.snippet = record.snippet.slice(0, 397) + "...";
  }
  if (typeof record.has_sufficient_data === "string") {
    record.has_sufficient_data = record.has_sufficient_data.toLowerCase() === "true";
  }

  for (const scoreKey of ["confidence_score", "critic_score"]) {
    if (record[scoreKey] !== undefined && record[scoreKey] !== null) {
      const n = Number(record[scoreKey]);
      if (Number.isFinite(n)) record[scoreKey] = Math.max(1, Math.min(10, Math.round(n)));
    }
  }
  if (record.deliverability_score !== undefined && record.deliverability_score !== null) {
    const n = Number(record.deliverability_score);
    if (Number.isFinite(n)) record.deliverability_score = Math.max(0, Math.min(100, Math.round(n)));
  }

  // Compute accurate positive integer word_count even if LLM outputs float, string, or 0.
  if (typeof record.body === "string" && record.body.trim()) {
    const computedWords = record.body.trim().split(/\s+/).filter(Boolean).length;
    const rawCount = Number(record.word_count);
    record.word_count = Number.isFinite(rawCount) && rawCount > 0 ? Math.round(rawCount) : computedWords;
  }

  return record;
}
function extractJsonContent(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) return trimmed.slice(firstBrace, lastBrace + 1);
  return trimmed;
}

async function runWithProvider<T>(
  provider: LLMProvider,
  { systemPrompt, userPrompt, schema, temperature, frequencyPenalty, presencePenalty }: Omit<StructuredLLMOptions<T>, "provider" | "allowFallback">,
  modelOverride?: string,
): Promise<T> {
  const config = getProviderConfig(provider);
  const activeModel = modelOverride || config.model;
  let lastError = "The response was not valid JSON.";
  const rawJsonSchema = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  delete rawJsonSchema.$schema;
  const schemaDescription = JSON.stringify(rawJsonSchema);
  const guardedSystemPrompt = `${systemPrompt.trim()}\n\nRequired JSON schema:\n${schemaDescription}\n\nRespond strictly in valid JSON matching the requested schema. Do not include markdown fences or extra commentary.`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const repairInstruction = attempt === 0 ? "" : `\n\nYour previous response failed validation: ${lastError}. Return corrected JSON only.`;
    let response: Response;
    try {
      await paceGeminiRequest(provider);
      const bodyPayload: Record<string, unknown> = {
        model: activeModel,
        temperature: temperature ?? config.defaultTemperature,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: guardedSystemPrompt },
          { role: "user", content: `${userPrompt}${repairInstruction}` },
        ],
      };
      // Only pass penalty sampling params to Groq (Gemini OpenAI-compat rejects them on some models).
      if (provider === "groq") {
        bodyPayload.max_completion_tokens = 1400;
        if (activeModel.includes("gpt-oss")) bodyPayload.reasoning_effort = "low";
        if (frequencyPenalty !== undefined) bodyPayload.frequency_penalty = frequencyPenalty;
        if (presencePenalty !== undefined) bodyPayload.presence_penalty = presencePenalty;
      }

      response = await fetchWithRetry(`${config.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(bodyPayload),
      }, { timeoutMs: 22_000, maxRetries: provider === "gemini" ? 2 : 1 });
    } catch (error) {
      throw new Error(`${provider} request failed: ${error instanceof Error ? error.message : "Unknown network error."}`);
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      if (provider === "gemini" && !modelOverride && activeModel !== "gemini-3.5-flash" && (response.status === 404 || response.status === 400)) {
        console.warn(`[LLM] Gemini model "${activeModel}" failed (${response.status}); retrying with gemini-3.5-flash.`);
        return runWithProvider(provider, { systemPrompt, userPrompt, schema, temperature, frequencyPenalty, presencePenalty }, "gemini-3.5-flash");
      }
      throw new Error(`${provider} request failed (${response.status}): ${detail.slice(0, 600) || response.statusText}`);
    }
    const payload: unknown = await response.json();
    const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
    if (typeof content !== "string") { lastError = "The model response did not contain JSON text."; continue; }
    try {
      const rawParsed: unknown = JSON.parse(extractJsonContent(content));
      const parsed = sanitizeStructuredValue(rawParsed);
      const result = schema.safeParse(parsed);
      if (result.success) return result.data;
      lastError = validationMessage(result.error);
    } catch (error) {
      lastError = error instanceof Error ? error.message : "JSON parsing failed.";
    }
  }
  throw new Error(`${provider} returned invalid structured output after 2 retries: ${lastError}`);
}

/** Calls the requested LLM provider for structured JSON, automatically falling back to the alternate configured provider on failure. */
export async function callStructuredLLM<T>({ provider, allowFallback = true, ...rest }: StructuredLLMOptions<T>): Promise<T> {
  const fallback: LLMProvider = provider === "gemini" ? "groq" : "gemini";
  try {
    return await runWithProvider(provider, rest);
  } catch (primaryError) {
    if (!allowFallback || !hasProviderConfig(fallback)) throw primaryError;
    console.warn(`[LLM] Primary provider "${provider}" failed (${primaryError instanceof Error ? primaryError.message : "error"}); falling back to "${fallback}".`);
    return runWithProvider(fallback, rest);
  }
}
