// PocketLight relay.
// The phone opens a WebSocket to /<token>/phone and keeps it open.
// An AI app sends MCP requests (POST) to /<token>/mcp.
// The relay passes each request down the WebSocket and returns the phone's answer.
// It never logs tokens or request bodies and never stores anything.

const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const MAX_BODY = 900000;
const TIMEOUT_MS = 25000;
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
  "access-control-allow-headers":
    "content-type,accept,authorization,mcp-session-id,mcp-protocol-version,last-event-id",
  "access-control-expose-headers": "mcp-session-id",
};

function plain(body, status) {
  return new Response(body, {
    status,
    headers: { ...CORS, "content-type": "text/plain; charset=utf-8" },
  });
}

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });
}

function errBody(id, code, message) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: id === undefined ? null : id,
    error: { code, message },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    const parts = new URL(request.url).pathname.split("/").filter(Boolean);
    if (parts.length === 0 || (parts.length === 1 && parts[0] === "health")) {
      return plain("PocketLight relay ok", 200);
    }
    if (parts.length !== 2 || !TOKEN_RE.test(parts[0])) {
      return plain("Not found", 404);
    }
    if (!["mcp", "phone", "status"].includes(parts[1])) {
      return plain("Not found", 404);
    }
    const stub = env.ROOM.get(env.ROOM.idFromName(parts[0]));
    return stub.fetch(request);
  },
};

export class Room {
  constructor(state, env) {
    this.state = state;
    this.pending = new Map();
    this.nextId = 1;
    // Answers keep-alive pings without waking the object.
    this.state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
  }

  livePhone() {
    for (const s of this.state.getWebSockets("phone")) {
      if (s.readyState === WebSocket.OPEN) return s;
    }
    return null;
  }

  async fetch(request) {
    const kind = new URL(request.url).pathname.split("/").filter(Boolean)[1];
    if (kind === "phone") return this.connectPhone(request);
    if (kind === "status") {
      return jsonResponse(
        { phone: this.livePhone() !== null, pending: this.pending.size },
        200
      );
    }
    return this.handleMcp(request);
  }

  connectPhone(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return plain("Expected a WebSocket", 426);
    }
    this.failAll(-32002, "The phone reconnected. Send the request again.");
    for (const old of this.state.getWebSockets("phone")) {
      try {
        old.close(4000, "replaced");
      } catch (e) {}
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.state.acceptWebSocket(server, ["phone"]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleMcp(request) {
    if (request.method !== "POST") {
      return new Response(null, {
        status: 405,
        headers: { ...CORS, allow: "POST" },
      });
    }
    const text = await request.text();
    if (text.length > MAX_BODY) {
      return new Response(errBody(null, -32600, "Request is too large"), {
        status: 413,
        headers: { ...CORS, "content-type": "application/json" },
      });
    }
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      return new Response(errBody(null, -32700, "Body is not valid JSON"), {
        status: 400,
        headers: { ...CORS, "content-type": "application/json" },
      });
    }
    const list = Array.isArray(msg) ? msg : [msg];
    const wants = list.some(
      (m) => m && typeof m === "object" && m.method !== undefined && m.id !== undefined
    );
    const rpcId = !Array.isArray(msg) && msg && msg.id !== undefined ? msg.id : null;

    const ws = this.livePhone();
    if (!ws) {
      if (!wants) return new Response(null, { status: 202, headers: CORS });
      return new Response(
        errBody(
          rpcId,
          -32001,
          "PocketLight is offline. Open PocketLight and switch MCP on."
        ),
        { status: 200, headers: { ...CORS, "content-type": "application/json" } }
      );
    }

    const rid = String(this.nextId++);
    const answer = new Promise((resolve) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(rid);
        if (p) {
          this.pending.delete(rid);
          this.settle(p, -32003, "The phone did not answer in time.");
        }
      }, TIMEOUT_MS);
      this.pending.set(rid, { resolve, timer, id: rpcId, wants });
    });
    try {
      ws.send(JSON.stringify({ t: "req", rid, body: text }));
    } catch (e) {
      const p = this.pending.get(rid);
      clearTimeout(p.timer);
      this.pending.delete(rid);
      this.settle(p, -32001, "Could not reach the phone.");
    }
    const res = await answer;
    const allowed = [200, 202, 400, 404, 500, 503];
    let status = allowed.includes(res.status) ? res.status : 200;
    const body = typeof res.body === "string" ? res.body : "";
    if (!body) status = status >= 400 ? status : 202;
    return new Response(body || null, {
      status,
      headers: { ...CORS, "content-type": "application/json" },
    });
  }

  // Resolves a pending request with an error, or with 202 for a notification.
  settle(p, code, message) {
    if (p.wants) {
      p.resolve({ status: 200, body: errBody(p.id, code, message) });
    } else {
      p.resolve({ status: 202, body: "" });
    }
  }

  failAll(code, message) {
    for (const [rid, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(rid);
      this.settle(p, code, message);
    }
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string") return;
    let m;
    try {
      m = JSON.parse(message);
    } catch (e) {
      return;
    }
    if (m && m.t === "res" && typeof m.rid === "string") {
      const p = this.pending.get(m.rid);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(m.rid);
      p.resolve({ status: m.status, body: typeof m.body === "string" ? m.body : "" });
    }
  }

  async webSocketClose(ws, code, reason, wasClean) {
    try {
      ws.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000, "closed");
    } catch (e) {}
    if (!this.livePhone()) this.failAll(-32001, "The phone went offline.");
  }

  async webSocketError(ws, error) {
    if (!this.livePhone()) this.failAll(-32001, "The phone went offline.");
  }
}
