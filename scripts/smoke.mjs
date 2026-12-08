// Smoke test against a running server: node scripts/smoke.mjs [url]
// Creates a room, checks it, then cancels it (which deletes it).
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = new URL(process.argv[2] ?? "http://localhost:3000/api/mcp");
const client = new Client({ name: "pairly-smoke", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(url));
const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;

const { tools } = await client.listTools();
console.log("server:", client.getServerVersion()?.name, "| tools:", tools.length);
console.log("list_games:", (await call("list_games")).games.map((g) => g.id).join(", "));
const created = await call("create_room", { nickname: "Smoke" });
console.log("create_room:", created.status, created.next_action, "code", created.room_code);
const status = await call("get_status", { player_token: created.player_token });
console.log("get_status:", status.status, status.next_action);
const ended = await call("end_match", { player_token: created.player_token, reason: "quit" });
console.log("end_match:", ended.status, ended.next_action);
await client.close();
