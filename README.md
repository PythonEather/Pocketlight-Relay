# PocketLight relay

A small Cloudflare Worker with one Durable Object. It sits between an AI app and the PocketLight MCP server on your phone.

    AI app --POST--> https://relay.pocketlight.workers.dev/<token>/mcp
                          |
                    Durable Object "Room" (one per token)
                          |
    phone  <==WebSocket== /<token>/phone   (the phone opens it and keeps it open)

## Addresses

- `GET /` or `/health`: plain text "PocketLight relay ok".
- `POST /<token>/mcp`: an MCP request (JSON-RPC) from the AI app. The reply is JSON.
- `GET /<token>/phone`: WebSocket upgrade, used by the phone.
- `GET /<token>/status`: `{"phone":true|false,"pending":n}`.

The token is 32 to 128 characters of A-Z, a-z, 0-9, `-` and `_`. Anything else gets 404. PocketLight makes the token.

## Messages on the WebSocket (text, JSON)

- Relay to phone: `{"t":"req","rid":"7","body":"<the raw JSON-RPC text>"}`
- Phone to relay: `{"t":"res","rid":"7","status":200,"body":"<raw JSON-RPC reply text>"}`
- A notification (no `id`) gets `status` 202 and an empty `body`.
- Keep-alive: the phone sends the text `ping` about every 30 seconds and the relay answers `pong` without waking.
- A second phone connection with the same token replaces the first (close code 4000).

## Errors the AI app sees (JSON-RPC)

- `-32001` the phone is offline (or went offline)
- `-32002` the phone reconnected, send the request again
- `-32003` the phone did not answer in 25 seconds
- `-32600` the request is over 900,000 characters
- `-32700` the body is not valid JSON

## Privacy

The relay stores nothing and logs nothing. Observability is off in `wrangler.jsonc`. Anyone who has the token has full access, so a new token on the phone kills the old link.

## Deploy

1. Make a GitHub repo `pocketlight-relay` and push these files.
2. In Cloudflare, Workers & Pages, open the Worker `relay`, Settings, connect the GitHub repo.
3. Each push deploys. The Worker name in `wrangler.jsonc` must stay `relay`.

## Test without the app

You need Node 22 or newer.

    node test/phone-sim.mjs https://relay.pocketlight.workers.dev <token>

Leave it running, then in a second session:

    curl -X POST https://relay.pocketlight.workers.dev/<token>/mcp -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

You should get a reply with one tool called `ping`.
