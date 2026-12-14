type FetchRetryOptions = { timeoutMs?: number; maxRetries?: number };
const backoffMs = [2_000, 5_000, 10_000];
const transientStatuses = new Set([429, 502, 503, 504]);

function delay(milliseconds: number) { return new Promise<void>((resolve) => setTimeout(resolve, milliseconds)); }
function retryDelay(attempt: number, response?: Response) {
  const retryAfter = response?.headers.get("retry-after");
  const seconds = retryAfter && Number.isFinite(Number(retryAfter)) ? Number(retryAfter) : 0;
  const base = Math.max(backoffMs[Math.min(attempt, backoffMs.length - 1)], seconds * 1_000);
  const jitter = base * (Math.random() * 0.4 - 0.2);
  return Math.round(Math.min(15_000, Math.max(0, base + jitter)));
}

/** Retries transient upstream failures with bounded exponential backoff and a hard timeout per attempt. */
export async function fetchWithRetry(input: RequestInfo | URL, init: RequestInit = {}, options: FetchRetryOptions = {}): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetries = options.maxRetries ?? 3;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs);
    let response: Response | undefined;
    try {
      response = await fetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      lastError = error;
    } finally { clearTimeout(timer); }
    if (response && (!transientStatuses.has(response.status) || attempt === maxRetries)) return response;
    if (response) await response.body?.cancel().catch(() => undefined);
    if (attempt === maxRetries) break;
    await delay(retryDelay(attempt, response));
  }
  const message = lastError instanceof Error ? lastError.message : "Unknown network error";
  throw new Error(`Request failed after ${maxRetries} retries: ${message}`);
}
