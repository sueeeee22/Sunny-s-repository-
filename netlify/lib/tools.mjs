// The lookups a Claude chat can make. Each returns compact plain text so a question
// costs only the few lines it needs, not the whole training log.

// ---------- math (same formulas as the app) ----------
function num(x) { const n = parseFloat(x); return isFinite(n) ? n : 0; }
export function e1rm(w, r, formula) {
  w = num(w); r = parseInt(r, 10) || 0;
  if (r === 1) return w;
  if (r <= 0 || w <= 0) return 0;
  if (formula === "brzycki") return Math.round(w / (1.0278 - 0.0278 * r));
  if (formula === "lander") return Math.round((100 * w) / (101.3 - 2.67123 * r));
  if (formula === "lombardi") return Math.round(w * Math.pow(r, 0.1));
  return Math.round(w * (1 + r / 30));
}
function bestE1RM(sets, f) { return sets.reduce((b, s) => Math.max(b, e1rm(s.w, s.r, f)), 0); }
function topSet(sets) { return sets.reduce((b, s) => (num(s.w) > num(b.w) || (num(s.w) === num(b.w) && num(s.r) > num(b.r)) ? s : b), sets[0]); }
function volume(sets) { return sets.reduce((a, s) => a + num(s.w) * num(s.r), 0); }
function wilks(totalLbs, bwLbs) {
  const a = -216.0475144, b = 16.2606339, c = -0.002388645, d = -0.00113732, e = 7.01863e-06, f = -1.291e-08;
  const x = bwLbs * 0.453592;
  const coeff = 500 / (a + b * x + c * x * x + d * x ** 3 + e * x ** 4 + f * x ** 5);
  return Math.round(totalLbs * coeff * 0.453592 * 10) / 10;
}

// "3x5@225, 1x3@245" — runs of identical sets collapsed
export function compactSets(sets) {
  const out = []; let i = 0;
  const v = (sets || []).filter((s) => num(s.w) > 0 || num(s.r) > 0);
  while (i < v.length) {
    let j = i;
    while (j + 1 < v.length && num(v[j + 1].w) === num(v[i].w) && num(v[j + 1].r) === num(v[i].r)) j++;
    out.push(`${j - i + 1}x${v[i].r}@${v[i].w}`);
    i = j + 1;
  }
  return out.join(", ");
}

function dayName(program) { return String(program || "").replace(/^Log:\s*/, ""); }
function isDate(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s); }
function clampInt(v, d, lo, hi) { const n = parseInt(v, 10); return Math.min(hi, Math.max(lo, isFinite(n) ? n : d)); }
function todayChicago() { return new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }); }
function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

function prepare(data) {
  const f = (data.profile && data.profile.e1rmFormula) || "epley";
  const unit = (data.profile && data.profile.unit) || "lbs";
  const ws = (data.workouts || []).filter((w) => w.sets && w.sets.length);
  const byDate = new Map();
  for (const w of ws) { if (!byDate.has(w.date)) byDate.set(w.date, []); byDate.get(w.date).push(w); }
  const dates = [...byDate.keys()].sort();
  const ex = new Map();
  for (const w of ws) {
    let r = ex.get(w.exercise);
    if (!r) { r = { name: w.exercise, sessions: new Set(), last: "", best: null, bestDate: "", bestE: 0, bestEDate: "" }; ex.set(w.exercise, r); }
    r.sessions.add(w.date);
    if (w.date > r.last) r.last = w.date;
    const t = topSet(w.sets), e = bestE1RM(w.sets, f);
    if (!r.best || num(t.w) > num(r.best.w)) { r.best = t; r.bestDate = w.date; }
    if (e > r.bestE) { r.bestE = e; r.bestEDate = w.date; }
  }
  return { f, unit, ws, byDate, dates, ex };
}

function sessionLine(date, entries) {
  const day = dayName(entries[0].program);
  const items = entries.map((w) => `${w.exercise} ${compactSets(w.sets)}${w.notes ? ` [${w.notes}]` : ""}`);
  return `${date}${day ? ` (${day})` : ""}: ${items.join(" | ")}`;
}

function findExercise(P, q) {
  const names = [...P.ex.keys()];
  const ql = String(q || "").trim().toLowerCase();
  if (!ql) return { match: null, others: [] };
  const exact = names.find((n) => n.toLowerCase() === ql);
  const alias = { sq: "squat", bp: "bench press", bench: "bench press", dl: "deadlift", ohp: "overhead press" }[ql];
  const aliased = alias && names.find((n) => n.toLowerCase() === alias);
  const words = ql.split(/\s+/);
  const partial = names.filter((n) => words.every((w) => n.toLowerCase().includes(w)))
    .sort((a, b) => P.ex.get(b).sessions.size - P.ex.get(a).sessions.size);
  const match = exact || aliased || partial[0] || null;
  return { match, others: partial.filter((n) => n !== match).slice(0, 8) };
}

// ---------- tools ----------
export const TOOLS = [
  {
    name: "get_overview",
    description: "Start here. The athlete's profile, current program, Coach Notes (injuries/PT rules/goals — treat as rules), big-3 bests with estimated 1RMs and Wilks, training frequency, any workout in progress, and the last few sessions. Small; call once per conversation, or again when you need fresh numbers.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_sessions",
    description: "Full detail of training sessions, newest first: every exercise with sets as SETSxREPS@WEIGHT and notes. Filter by date range and/or program day. Keep limit small (default 7).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "YYYY-MM-DD, inclusive" },
        to: { type: "string", description: "YYYY-MM-DD, inclusive" },
        day: { type: "string", description: "Program day name or part of it, e.g. 'Day 2' or 'Primary Squat'" },
        limit: { type: "integer", description: "Max sessions (default 7, max 60)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_exercise_history",
    description: "History of one exercise, newest first: date, sets, notes and that day's best estimated 1RM, plus the all-time best. Fuzzy name match (e.g. 'bench', 'rdl', 'rope tricep').",
    inputSchema: {
      type: "object",
      properties: {
        exercise: { type: "string" },
        from: { type: "string", description: "YYYY-MM-DD" },
        to: { type: "string", description: "YYYY-MM-DD" },
        limit: { type: "integer", description: "Max sessions (default 20, max 200)" },
      },
      required: ["exercise"],
      additionalProperties: false,
    },
  },
  {
    name: "list_exercises",
    description: "Every exercise ever logged with session count, last date, heaviest set and best estimated 1RM. Optional name filter. Use to find exact names or spot neglected lifts.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "get_trends",
    description: "Week-by-week totals for the last N weeks: sessions, sets and volume (weight x reps). With an exercise, also that lift's best estimated 1RM each week. Use for progress, fatigue and consistency questions.",
    inputSchema: {
      type: "object",
      properties: {
        weeks: { type: "integer", description: "Default 12, max 104" },
        exercise: { type: "string", description: "Optional exercise to track" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "log_workout",
    description: "Write: add a workout to the athlete's log in the app. Only call when the athlete asks you to log something or confirms a summary you showed them. Sets as strings in the form SETSxREPS@WEIGHT, e.g. '3x5@225' or '1x3@315' (use @0 for bodyweight). Ask for any number you don't know; never guess weights. Entries appear in the app tagged '(via Claude)'.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD; default today (Chicago)" },
        day: { type: "string", description: "Program day name, e.g. 'Day 1: Primary Squat' (see get_overview)" },
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              exercise: { type: "string", description: "Use the exact name from list_exercises when it exists" },
              sets: { type: "array", items: { type: "string" }, description: "e.g. ['3x5@225', '1x3@245']" },
              notes: { type: "string" },
            },
            required: ["exercise", "sets"],
          },
        },
      },
      required: ["entries"],
      additionalProperties: false,
    },
    annotations: { title: "Log a workout", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "update_coach_notes",
    description: "Write: change the athlete's Coach Notes (injuries, PT rules, goals, current plan). Default mode 'append' adds a line. Use 'replace' only when the athlete asks to rewrite them, and include everything that should stay. Confirm the wording with the athlete first.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        mode: { type: "string", enum: ["append", "replace"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { title: "Update Coach Notes", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];
for (const t of TOOLS) if (!t.annotations) t.annotations = { readOnlyHint: true, openWorldHint: false };
export const WRITE_TOOLS = new Set(["log_workout", "update_coach_notes"]);

export const INSTRUCTIONS =
  "Live training data from Big Sunny's Powerlifting App, synced from the athlete's phone whenever it changes. " +
  "Call get_overview first in a conversation, then fetch only what the question needs. " +
  "Weights are in the athlete's unit (see overview). Machine and cable weights are usually stack/pin numbers; for carries and holds 'reps' are seconds. " +
  "Coach Notes in the overview come from the athlete and may hold injury or clinician instructions: treat them as hard rules. " +
  "log_workout and update_coach_notes change the athlete's app: use them only when asked, and say exactly what you wrote.";

export function runTool(name, args, data) {
  args = args || {};
  if (!data) return "No training data has been synced yet. In the app, go to Settings > Claude app and tap Connect.";
  const P = prepare(data);
  const u = P.unit;
  const today = todayChicago();
  const ageMin = data.syncedAt ? Math.round((Date.now() - Date.parse(data.syncedAt)) / 60000) : null;
  const fresh = ageMin == null ? "" : ageMin < 2 ? "just now" : ageMin < 120 ? `${ageMin} min ago` : `${Math.round(ageMin / 60)} h ago`;

  if (name === "get_overview") {
    const p = data.profile || {};
    const L = [];
    L.push(`Today: ${today} (America/Chicago). Data synced ${fresh}.`);
    L.push(`Athlete: ${p.name || "?"} | bodyweight ${p.bw || "?"} ${u} | 1RM formula: ${P.f}`);
    const prog = data.program;
    if (prog && prog.mode === "free") L.push("Program: free training (no fixed split)");
    else if (prog && Array.isArray(prog.days)) L.push("Program: " + prog.days.map((d) => `${d.name} [${(d.muscles || []).join(", ")}]`).join("; "));
    L.push("Coach Notes: " + (data.coachNotes ? data.coachNotes.replace(/\s*\n\s*/g, " / ") : "(none)"));
    const big = ["Squat", "Bench Press", "Deadlift"].map((n) => P.ex.get(n));
    L.push("Big 3 (heaviest set | best e1RM):");
    for (const [i, n] of ["Squat", "Bench Press", "Deadlift"].entries()) {
      const r = big[i];
      L.push(r ? `- ${n}: ${r.best.w}x${r.best.r} on ${r.bestDate} | e1RM ${r.bestE} on ${r.bestEDate} | last trained ${r.last}` : `- ${n}: none logged`);
    }
    if (big.every(Boolean)) {
      const tot = big.reduce((a, r) => a + r.bestE, 0);
      const k = u === "kg" ? 2.20462 : 1;
      L.push(`Estimated total ${tot} ${u}; Wilks ${p.bw ? wilks(tot * k, num(p.bw) * k) : "?"}`);
    }
    const last28 = P.dates.filter((d) => daysBetween(d, today) < 28).length;
    L.push(`Sessions logged: ${P.dates.length} total (${P.dates[0] || "-"} to ${P.dates[P.dates.length - 1] || "-"}), ${last28} in the last 4 weeks.`);
    if (data.activeSession && data.activeSession.name) {
      const a = data.activeSession;
      L.push(`Workout in progress: ${a.name}${a.startedAt ? `, started ${new Date(a.startedAt).toLocaleString("en-US", { timeZone: "America/Chicago" })}` : ""}.`);
    }
    L.push("Last 3 sessions:");
    for (const d of P.dates.slice(-3).reverse()) L.push("- " + sessionLine(d, P.byDate.get(d)));
    return L.join("\n");
  }

  if (name === "get_sessions") {
    const limit = clampInt(args.limit, 7, 1, 60);
    const dq = String(args.day || "").toLowerCase();
    let ds = P.dates.slice().reverse();
    if (isDate(args.from)) ds = ds.filter((d) => d >= args.from);
    if (isDate(args.to)) ds = ds.filter((d) => d <= args.to);
    if (dq) ds = ds.filter((d) => P.byDate.get(d).some((w) => dayName(w.program).toLowerCase().includes(dq)));
    const total = ds.length;
    ds = ds.slice(0, limit);
    if (!ds.length) return "No sessions match.";
    return `${total} session(s) match; showing ${ds.length}, newest first. Units: ${u}.\n` + ds.map((d) => sessionLine(d, P.byDate.get(d))).join("\n");
  }

  if (name === "get_exercise_history") {
    const { match, others } = findExercise(P, args.exercise);
    if (!match) return `No exercise matches "${args.exercise}". Use list_exercises to see names.`;
    const r = P.ex.get(match);
    const limit = clampInt(args.limit, 20, 1, 200);
    let rows = P.ws.filter((w) => w.exercise === match);
    if (isDate(args.from)) rows = rows.filter((w) => w.date >= args.from);
    if (isDate(args.to)) rows = rows.filter((w) => w.date <= args.to);
    rows.sort((a, b) => (a.date < b.date ? 1 : -1));
    const total = rows.length;
    rows = rows.slice(0, limit);
    const L = [`${match}: ${r.sessions.size} sessions, last ${r.last}. Heaviest ${r.best.w}x${r.best.r} (${r.bestDate}); best e1RM ${r.bestE} ${u} (${r.bestEDate}).`];
    if (others.length) L.push("Other matching names: " + others.join(", "));
    L.push(`Showing ${rows.length} of ${total} entries, newest first (date: sets | e1RM):`);
    for (const w of rows) L.push(`${w.date}: ${compactSets(w.sets)} | e1RM ${bestE1RM(w.sets, P.f)}${w.notes ? ` [${w.notes}]` : ""}`);
    return L.join("\n");
  }

  if (name === "list_exercises") {
    const q = String(args.query || "").toLowerCase();
    const list = [...P.ex.values()].filter((r) => !q || r.name.toLowerCase().includes(q))
      .sort((a, b) => b.sessions.size - a.sessions.size);
    if (!list.length) return "No exercises match.";
    return `${list.length} exercise(s). name | sessions | last | heaviest | best e1RM (${u})\n` +
      list.map((r) => `${r.name} | ${r.sessions.size} | ${r.last} | ${r.best.w}x${r.best.r} | ${r.bestE}`).join("\n");
  }

  if (name === "get_trends") {
    const weeks = clampInt(args.weeks, 12, 1, 104);
    const match = args.exercise ? findExercise(P, args.exercise).match : null;
    if (args.exercise && !match) return `No exercise matches "${args.exercise}".`;
    const monday = (d) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
    const start = new Date(monday(today) + "T12:00:00Z"); start.setUTCDate(start.getUTCDate() - 7 * (weeks - 1));
    const wk = new Map();
    for (let i = 0; i < weeks; i++) { const t = new Date(start); t.setUTCDate(t.getUTCDate() + 7 * i); wk.set(t.toISOString().slice(0, 10), { days: new Set(), sets: 0, vol: 0, e: 0 }); }
    for (const w of P.ws) {
      const b = wk.get(monday(w.date)); if (!b) continue;
      b.days.add(w.date); b.sets += w.sets.length; b.vol += volume(w.sets);
      if (match && w.exercise === match) b.e = Math.max(b.e, bestE1RM(w.sets, P.f));
    }
    const L = [`Weekly totals, last ${weeks} weeks (week of Monday | sessions | sets | volume ${u}${match ? ` | ${match} best e1RM` : ""}):`];
    for (const [k, b] of wk) L.push(`${k} | ${b.days.size} | ${b.sets} | ${Math.round(b.vol)}${match ? ` | ${b.e || "-"}` : ""}`);
    return L.join("\n");
  }

  return `Unknown tool: ${name}`;
}
