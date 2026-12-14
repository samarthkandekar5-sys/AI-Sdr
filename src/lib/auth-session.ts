const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;
const encoder = new TextEncoder();
function toBase64Url(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""); }
function fromBase64Url(value: string) { const normalized = value.replaceAll("-", "+").replaceAll("_", "/"); return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")), (char) => char.charCodeAt(0)); }
async function signature(payload: string, password: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload))));
}
export async function createSessionToken(password: string) {
  const payload = `${Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS}`;
  return `${payload}.${await signature(payload, password)}`;
}
export async function verifySessionToken(token: string | undefined, password: string) {
  if (!token) return false;
  const [payload, provided, ...extra] = token.split(".");
  if (!payload || !provided || extra.length || !/^\d+$/.test(payload) || Number(payload) < Math.floor(Date.now() / 1000)) return false;
  try {
    const expected = fromBase64Url(await signature(payload, password)); const actual = fromBase64Url(provided);
    if (expected.length !== actual.length) return false;
    let difference = 0; for (let index = 0; index < expected.length; index += 1) difference |= expected[index] ^ actual[index];
    return difference === 0;
  } catch { return false; }
}
export const sessionCookieName = "sdr_session";
export const sessionLifetimeSeconds = SESSION_LIFETIME_SECONDS;
