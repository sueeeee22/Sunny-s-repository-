// Where synced training data lives: one Netlify Blobs entry per phone, keyed by a
// hash of that phone's private link code (the code itself is never stored).
import { getStore } from "@netlify/blobs";

export const MAX_BYTES = 8 * 1024 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,128}$/;

export function validToken(t) { return typeof t === "string" && TOKEN_RE.test(t); }

export async function keyFor(token) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bigsunny:" + token));
  return "u/" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let _store = null;
export function store() {
  if (globalThis.__BIGSUNNY_TEST_STORE) return globalThis.__BIGSUNNY_TEST_STORE;
  if (!_store) _store = getStore({ name: "bigsunny-sync", consistency: "strong" });
  return _store;
}

export async function loadData(token) {
  const raw = await store().get(await keyFor(token));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function tokenFrom(req, context) {
  const fromPath = context && context.params && context.params.token;
  if (fromPath) return fromPath;
  const h = req.headers;
  const key = h.get("x-api-key");
  if (key) return key.trim();
  const auth = h.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

export function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });
}
