// The app sends its data here whenever it changes.
//   POST   /api/sync  -> replace this phone's synced copy
//   GET    /api/sync  -> when it was last synced
//   DELETE /api/sync  -> remove the synced copy (Disconnect)
//   GET    /api/inbox -> changes a Claude chat made that the app hasn't applied yet
// The phone's private link code goes in the Authorization: Bearer header.
import { store, keyFor, validToken, tokenFrom, json, MAX_BYTES } from "../lib/store.mjs";
import { readInbox, writeInbox, applyOp } from "../lib/ops.mjs";

export default async (req, context) => {
  const token = tokenFrom(req, context);
  if (!validToken(token)) return json({ ok: false, error: "missing or invalid link code" }, 401);
  const key = await keyFor(token);

  if (new URL(req.url).pathname === "/api/inbox") {
    if (req.method !== "GET") return json({ ok: false, error: "method not allowed" }, 405, { allow: "GET" });
    return json({ ok: true, ops: await readInbox(key) });
  }
  if (req.method === "GET") {
    const raw = await store().get(key);
    if (!raw) return json({ ok: true, synced: false });
    const d = JSON.parse(raw);
    return json({ ok: true, synced: true, syncedAt: d.syncedAt, entries: (d.workouts || []).length });
  }
  if (req.method === "DELETE") {
    await store().delete(key);
    await writeInbox(key, []);
    return json({ ok: true, deleted: true });
  }
  if (req.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405, { allow: "GET, POST, DELETE" });

  const text = await req.text();
  if (text.length > MAX_BYTES) return json({ ok: false, error: "too large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ ok: false, error: "bad JSON" }, 400); }
  if (!body || !Array.isArray(body.workouts)) return json({ ok: false, error: "workouts missing" }, 400);

  const clean = {
    version: 1,
    syncedAt: new Date().toISOString(),
    appBuild: String(body.appBuild || ""),
    profile: body.profile && typeof body.profile === "object" ? body.profile : {},
    program: body.program && typeof body.program === "object" ? body.program : null,
    coachNotes: typeof body.coachNotes === "string" ? body.coachNotes : "",
    activeSession: body.activeSession && typeof body.activeSession === "object" ? body.activeSession : null,
    workouts: body.workouts.filter((w) => w && typeof w.date === "string" && typeof w.exercise === "string" && Array.isArray(w.sets)),
  };
  // Changes from Claude that this upload doesn't include yet: drop the ones the app
  // says it applied, and re-apply the rest so the synced copy never loses them.
  const applied = new Set(Array.isArray(body.applied) ? body.applied.map(String) : []);
  const pending = (await readInbox(key)).filter((op) => !applied.has(op.id));
  for (const op of pending) applyOp(clean, op);
  await writeInbox(key, pending);
  await store().set(key, JSON.stringify(clean));
  return json({ ok: true, syncedAt: clean.syncedAt, entries: clean.workouts.length });
};

export const config = { path: ["/api/sync", "/api/inbox"] };
