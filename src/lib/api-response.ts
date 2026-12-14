/** Read API JSON without masking empty or non-JSON server responses with a SyntaxError. */
export async function readApiResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text.trim()) {
    throw new Error(`The server returned an empty response (${response.status}). Check the API route and server logs.`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`The server returned an invalid response (${response.status}). Check the API route and server logs.`);
  }

  if (!response.ok) {
    const error = payload && typeof payload === "object" && "error" in payload ? payload.error : null;
    throw new Error(typeof error === "string" ? error : `Request failed (${response.status}).`);
  }
  return payload as T;
}
