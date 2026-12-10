// Pretends to be the phone. Needs Node 22 or newer (built-in WebSocket).
// Usage: node test/phone-sim.mjs <relay base url> <token>
const [base, token] = process.argv.slice(2);
if (!base || !token) {
  console.log("Usage: node test/phone-sim.mjs https://relay.pocketlight.workers.dev <token>");
  process.exit(1);
}
const ws = new WebSocket(base.replace(/^http/, "ws") + "/" + token + "/phone");
ws.onopen = () => console.log("phone connected");
ws.onclose = (e) => console.log("phone closed", e.code);
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.t !== "req") return;
  const rpc = JSON.parse(m.body);
  let out = null;
  if (rpc.method === "initialize") {
    out = { jsonrpc: "2.0", id: rpc.id, result: {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "pocketlight-sim", version: "0" } } };
  } else if (rpc.method === "tools/list") {
    out = { jsonrpc: "2.0", id: rpc.id, result: { tools: [{
      name: "ping", description: "Returns pong",
      inputSchema: { type: "object", properties: {} } }] } };
  } else if (rpc.method === "tools/call") {
    out = { jsonrpc: "2.0", id: rpc.id, result: {
      content: [{ type: "text", text: "pong" }] } };
  }
  console.log("request:", rpc.method);
  ws.send(JSON.stringify(out
    ? { t: "res", rid: m.rid, status: 200, body: JSON.stringify(out) }
    : { t: "res", rid: m.rid, status: 202, body: "" }));
};
setInterval(() => { try { ws.send("ping"); } catch (e) {} }, 30000);
