// Changes a Claude chat asks for. Each change is an "op" that is
//   1. applied to the synced copy right away, so the chat sees it immediately, and
//   2. kept in this phone's inbox until the app confirms it applied the op itself.
// Ops are applied exactly once per copy: logged entries carry stable ids, and the
// app reports which ops it has applied with every sync.
import { store, keyFor } from "./store.mjs";

const INBOX_MAX_AGE = 30 * 86400000;

function num(x) { const n = parseFloat(x); return isFinite(n) ? n : NaN; }
function todayChicago() { return new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }); }
function addDays(d, n) { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function opId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// "3x5@225" or {w,r} -> [{w,r},...]
function parseSets(sets) {
  const out = [];
  const add = (w, r, n = 1) => { for (let i = 0; i < n; i++) out.push({ w, r }); };
  for (const s of Array.isArray(sets) ? sets : [sets]) {
    if (s && typeof s === "object") {
      const w = num(s.w ?? s.weight), r = parseInt(s.r ?? s.reps, 10), n = parseInt(s.count ?? s.sets ?? 1, 10) || 1;
      if (isFinite(w) && isFinite(r)) add(w, r, Math.min(n, 30));
      else throw new Error("each set needs weight and reps");
    } else if (typeof s === "string") {
      for (const part of s.split(/[,;]+/)) {
        const t = part.trim().replace(/\s+/g, ""); if (!t) continue;
        // Only SETSxREPS@WEIGHT: "225x5" vs "3x5" is too easy to misread.
        const m = t.match(/^(\d+)x(\d+)@(\d+(?:\.\d+)?)$/i);     // 3x5@225 ; bodyweight 3x10@0
        if (m) { add(num(m[3]), parseInt(m[2], 10), Math.min(parseInt(m[1], 10), 30)); continue; }
        throw new Error(`can't read sets "${part.trim()}". Write them as SETSxREPS@WEIGHT, e.g. 3x5@225 (use @0 for bodyweight)`);
      }
    }
  }
  for (const s of out) {
    if (!(s.w >= 0 && s.w <= 2000)) throw new Error("weight out of range");
    if (!(s.r >= 0 && s.r <= 500)) throw new Error("reps out of range");
  }
  if (!out.length) throw new Error("no sets given");
  if (out.length > 50) throw new Error("too many sets");
  return out;
}

export function buildOp(name, args) {
  args = args || {};
  if (name === "log_workout") {
    const today = todayChicago();
    const date = args.date || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("date must be YYYY-MM-DD");
    if (date > addDays(today, 1)) throw new Error("date is in the future");
    const entries = Array.isArray(args.entries) ? args.entries : [];
    if (!entries.length || entries.length > 30) throw new Error("give 1 to 30 exercises in entries");
    return {
      id: opId(), at: Date.now(), type: "log_workout", date,
      day: String(args.day || "").slice(0, 80),
      entries: entries.map((e) => {
        const exercise = String((e && e.exercise) || "").trim().slice(0, 80);
        if (!exercise) throw new Error("each entry needs an exercise name");
        return { exercise, sets: parseSets(e.sets), notes: String(e.notes || "").slice(0, 300) };
      }),
    };
  }
  if (name === "update_coach_notes") {
    const mode = args.mode === "replace" ? "replace" : "append";
    const text = String(args.text || "").trim();
    if (!text) throw new Error("text is empty");
    if (text.length > 8000) throw new Error("text too long");
    return { id: opId(), at: Date.now(), type: "coach_notes", mode, text };
  }
  throw new Error("unknown write tool");
}

// Same rules as the app's applyClaudeOp() in index.html.
export function applyOp(data, op) {
  if (op.type === "log_workout") {
    data.workouts = data.workouts || [];
    const have = new Set(data.workouts.map((w) => w._id));
    op.entries.forEach((e, i) => {
      const _id = `cl-${op.id}-${i}`;
      if (have.has(_id)) return;
      data.workouts.push({ _id, date: op.date, program: "Log: " + (op.day || "Logged via Claude"), exercise: e.exercise, sets: e.sets, notes: (e.notes ? e.notes + " " : "") + "(via Claude)" });
    });
  } else if (op.type === "coach_notes") {
    const cur = data.coachNotes || "";
    data.coachNotes = op.mode === "replace" || !cur.trim() ? op.text : cur.replace(/\s+$/, "") + "\n" + op.text;
  }
  return data;
}

export async function readInbox(key) {
  const raw = await store().get(key + ":inbox");
  let ops = [];
  try { ops = raw ? JSON.parse(raw) : []; } catch { ops = []; }
  return ops.filter((o) => o && o.id && Date.now() - (o.at || 0) < INBOX_MAX_AGE);
}
export async function writeInbox(key, ops) {
  if (ops.length) await store().set(key + ":inbox", JSON.stringify(ops));
  else await store().delete(key + ":inbox");
}

// Called by the MCP server for a write tool.
export async function performWrite(token, name, args) {
  const key = await keyFor(token);
  const raw = await store().get(key);
  if (!raw) return { ok: false, text: "Nothing synced yet, so there is nowhere to write. In the app: Settings > Claude app > Connect." };
  const op = buildOp(name, args);
  const data = applyOp(JSON.parse(raw), op);
  const ops = await readInbox(key);
  ops.push(op);
  await writeInbox(key, ops);
  await store().set(key, JSON.stringify(data));
  if (op.type === "log_workout") {
    const lines = op.entries.map((e) => `- ${e.exercise}: ${e.sets.map((s) => s.w + "x" + s.r).join(", ")}${e.notes ? ` [${e.notes}]` : ""}`);
    return { ok: true, text: `Logged for ${op.date}${op.day ? ` (${op.day})` : ""}:\n${lines.join("\n")}\nIt appears in the app within about a minute while the app is open, or the next time it's opened. Entries are tagged "(via Claude)" and can be edited or deleted in the app.` };
  }
  return { ok: true, text: `Coach Notes ${op.mode === "replace" ? "replaced" : "updated"}. Now reads:\n${data.coachNotes}` };
}
