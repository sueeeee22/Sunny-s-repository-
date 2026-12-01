// Remote MCP server (Streamable HTTP, stateless, JSON responses) that lets a Claude
// chat read this phone's synced training data, log workouts and update Coach Notes.
//   Connector URL: https://<site>/mcp/<link code>   (or /mcp with an x-api-key header)
import { loadData, validToken, tokenFrom, json } from "../lib/store.mjs";
import { TOOLS, INSTRUCTIONS, runTool, WRITE_TOOLS } from "../lib/tools.mjs";
import { performWrite } from "../lib/ops.mjs";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "big-sunny-training", title: "Big Sunny's Training Data", version: "1.1.0" };

async function handle(msg, token) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return fail(-32600, "Invalid Request");
  const isNotification = id === undefined || id === null;

  if (method.startsWith("notifications/")) return null;
  if (method === "initialize") {
    const asked = params && params.protocolVersion;
    return reply({
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[1],
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER,
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "resources/list") return reply({ resources: [] });
  if (method === "resources/templates/list") return reply({ resourceTemplates: [] });
  if (method === "prompts/list") return reply({ prompts: [] });
  if (method === "tools/call") {
    const name = params && params.name;
    if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
    if (WRITE_TOOLS.has(name)) {
      try {
        const r = await performWrite(token, name, params.arguments);
        return reply({ content: [{ type: "text", text: r.text }], isError: !r.ok });
      } catch (e) {
        return reply({ content: [{ type: "text", text: "Not saved: " + (e && e.message) }], isError: true });
      }
    }
    try {
      const data = await loadData(token);
      return reply({ content: [{ type: "text", text: runTool(name, params.arguments, data) }], isError: false });
    } catch (e) {
      return reply({ content: [{ type: "text", text: "Could not read training data: " + (e && e.message) }], isError: true });
    }
  }
  if (isNotification) return null;
  return fail(-32601, `Method not found: ${method}`);
}

export default async (req, context) => {
  const token = tokenFrom(req, context);
  if (!validToken(token)) return json({ error: "Unknown link. Copy the connector link from the app: Settings > Claude app." }, 404);
  if (req.method === "GET" || req.method === "DELETE") {
    return new Response("This MCP server does not offer a stream; use POST.", { status: 405, headers: { allow: "POST" } });
  }
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

  let body;
  try { body = JSON.parse(await req.text()); }
  catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }

  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, token)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const res = await handle(body, token);
  return res ? json(res) : new Response(null, { status: 202 });
};

export const config = { path: ["/mcp/:token", "/mcp"] };
