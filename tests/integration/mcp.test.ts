import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { POST, GET, DELETE } from "@/app/api/mcp/route";
import { closeDb, getDb, roomsCollection } from "@/lib/db";
import { resetClock } from "@/lib/time";

type Json = Record<string, unknown>;

/** An MCP client wired straight into the route handler: no HTTP server needed. */
async function connect(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://pairly.test/api/mcp"), {
    fetch: async (url, init) => {
      const req = new Request(url, init);
      const handler = req.method === "GET" ? GET : req.method === "DELETE" ? DELETE : POST;
      return handler(req);
    },
  });
  const client = new Client({ name: "pairly-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Json = {}) {
  const res = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    structuredContent?: Json;
    isError?: boolean;
  };
  return { ...res, data: (res.structuredContent ?? {}) as Json, text: res.content[0]?.text ?? "" };
}

async function pairUp(a: Client, b: Client, create: Json = {}) {
  const created = await call(a, "create_room", { nickname: "Arjun", ...create });
  const joined = await call(b, "join_room", { room_code: created.data.room_code, nickname: "Riya" });
  return {
    code: created.data.room_code as string,
    tokenA: created.data.player_token as string,
    tokenB: joined.data.player_token as string,
    created,
    joined,
  };
}

let A: Client;
let B: Client;

beforeEach(async () => {
  resetClock();
  await (await roomsCollection()).deleteMany({});
  A ??= await connect();
  B ??= await connect();
});

afterAll(async () => {
  await A?.close();
  await B?.close();
  await (await getDb()).dropDatabase();
  await closeDb();
});

describe("tool list", () => {
  it("exposes exactly the nine tools, with read-only hints on the status tools", async () => {
    const { tools } = await A.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["create_room", "end_match", "get_status", "join_room", "list_games", "rejoin_room", "start_round", "submit", "wait_for_partner"].sort(),
    );
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name).sort();
    expect(readOnly).toEqual(["get_status", "list_games", "wait_for_partner"]);
    for (const t of tools) {
      expect(t.description?.length).toBeGreaterThan(20);
      expect(t.inputSchema.additionalProperties).toBe(false);
    }
  });

  it("sends server instructions and identifies as pairly-mcp", async () => {
    expect(A.getInstructions()).toMatch(/player_token/);
    expect(A.getInstructions()).toMatch(/partner_text/);
    expect(A.getServerVersion()?.name).toBe("pairly-mcp");
  });

  it("lists the two launch games without touching the database", async () => {
    const res = await call(A, "list_games");
    expect(res.isError).toBeFalsy();
    expect((res.data.games as Json[]).map((g) => g.id)).toEqual(["two_truths", "same_page"]);
  });
});

describe("pairing over MCP", () => {
  it("creates and joins, returning tokens, PINs and next steps", async () => {
    const { created, joined, code } = await pairUp(A, B, { stake: "Loser makes chai" });
    expect(created.isError).toBeFalsy();
    expect(created.data).toMatchObject({ status: "waiting", next_action: "share_code", room_code: code });
    expect(created.data.seat_pin).toMatch(/^\d{4}$/);
    expect(created.data.invite).toContain(code);
    expect(created.text).toContain(code);

    expect(joined.data).toMatchObject({ status: "active", next_action: "start_round" });
    expect(joined.data.partner).toEqual({ name: "Arjun", joined: true });
    expect(joined.text).toContain("Arjun");
  });

  it("shows only the last 4 characters of the token in what the player sees", async () => {
    const { created, tokenA } = await pairUp(A, B);
    expect(created.data.say_to_player).not.toContain(tokenA);
    expect((created.data.you as Json).token_hint).toBe(`…${tokenA.slice(-4)}`);
    expect(created.text.split("\n")[0]).not.toContain(tokenA);
  });

  it("never sends hashes and keeps every response under 2 KB", async () => {
    const { created, joined, tokenA } = await pairUp(A, B);
    const status = await call(A, "get_status", { player_token: tokenA });
    for (const r of [created, joined, status]) {
      expect(r.text).not.toMatch(/tokenHash|pinHash/);
      expect(Buffer.byteLength(r.text, "utf8")).toBeLessThan(2048);
    }
  });

  it("rejects a third player", async () => {
    const { code } = await pairUp(A, B);
    const C = await connect();
    const res = await call(C, "join_room", { room_code: code, nickname: "Eve" });
    await C.close();
    expect(res.isError).toBe(true);
    expect((res.data.error as Json).code).toBe("ROOM_FULL");
    expect(res.text).not.toMatch(/Arjun|Riya/);
  });

  it("gives friendly errors for bad tokens and unknown codes", async () => {
    const bad = await call(A, "get_status", { player_token: "not-a-real-token-not-a-real-token-123" });
    expect(bad.isError).toBe(true);
    expect((bad.data.error as Json).code).toBe("INVALID_TOKEN");
    expect(bad.text).toMatch(/PIN/);

    const missing = await call(A, "join_room", { room_code: "ZZZZZZ", nickname: "x" });
    expect((missing.data.error as Json).code).toBe("ROOM_NOT_FOUND");
  });

  it("rejects unknown fields and out-of-range inputs", async () => {
    const extra = await call(A, "create_room", { nickname: "A", sneaky: true });
    expect(extra.isError).toBe(true);
    const badBestOf = await call(A, "create_room", { nickname: "A", best_of: 4 });
    expect(badBestOf.isError).toBe(true);
    const badWait = await call(A, "wait_for_partner", { player_token: "x".repeat(43), timeout_seconds: 300 });
    expect(badWait.isError).toBe(true);
  });

  it("rejoins with the PIN from a new chat and voids the old token", async () => {
    const { code, tokenB, joined } = await pairUp(A, B);
    const fresh = await connect();
    const re = await call(fresh, "rejoin_room", { room_code: code.toLowerCase(), seat_pin: joined.data.seat_pin });
    await fresh.close();
    expect(re.isError).toBeFalsy();
    expect(re.data.player_token).not.toBe(tokenB);
    expect((await call(B, "get_status", { player_token: tokenB })).isError).toBe(true);
    expect((await call(B, "get_status", { player_token: re.data.player_token })).isError).toBeFalsy();
  });
});

describe("wait_for_partner", () => {
  it("returns as soon as the partner joins", async () => {
    const created = await call(A, "create_room", { nickname: "Arjun" });
    const started = Date.now();
    const waiting = call(A, "wait_for_partner", { player_token: created.data.player_token, timeout_seconds: 20 });
    setTimeout(() => void call(B, "join_room", { room_code: created.data.room_code, nickname: "Riya" }), 800);
    const res = await waiting;
    expect(Date.now() - started).toBeLessThan(8000);
    expect(res.data).toMatchObject({ changed: true, status: "active", next_action: "start_round" });
  });

  it("times out with next_action wait when nothing happens", async () => {
    const created = await call(A, "create_room", { nickname: "Arjun" });
    const res = await call(A, "wait_for_partner", { player_token: created.data.player_token, timeout_seconds: 5 });
    expect(res.data).toMatchObject({ changed: false, next_action: "wait", status: "waiting" });
    expect(res.data.say_to_player).toContain(created.data.room_code as string);
  });
});

describe("ending over MCP", () => {
  it("shows the recap to both players, then deletes the room", async () => {
    const { tokenA, tokenB } = await pairUp(A, B, { stake: "Loser makes chai" });
    const ended = await call(A, "end_match", { player_token: tokenA, reason: "quit" });
    expect(ended.data).toMatchObject({ status: "ended", next_action: "new_game" });
    expect(ended.text).toContain("Loser makes chai");
    expect(await (await roomsCollection()).countDocuments()).toBe(1);

    const seen = await call(B, "get_status", { player_token: tokenB });
    expect(seen.data).toMatchObject({ status: "ended", next_action: "show_recap" });
    expect(seen.data.recap).toEqual({ result: "tie", score: { you: 0, partner: 0 } });
    expect(seen.data.say_to_player).toContain("Loser makes chai");
    expect(seen.data.say_to_player).toContain("now deleted");
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("answers a write after the match ended with ROOM_ENDED and the recap", async () => {
    const { tokenA, tokenB } = await pairUp(A, B);
    await call(A, "end_match", { player_token: tokenA });
    const res = await call(B, "start_round", { player_token: tokenB });
    expect(res.isError).toBe(true);
    expect((res.data.error as Json).code).toBe("ROOM_ENDED");
    expect(res.data.recap).toBeTruthy();
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("cancels a room nobody joined", async () => {
    const created = await call(A, "create_room", { nickname: "Arjun" });
    const res = await call(A, "end_match", { player_token: created.data.player_token });
    expect(res.data).toMatchObject({ status: "ended", next_action: "new_game" });
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });
});

describe("logging", () => {
  it("never logs tokens, PINs, nicknames or stakes", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { tokenA, tokenB, joined, created } = await pairUp(A, B, { stake: "SecretStakeText" });
      await call(A, "get_status", { player_token: tokenA });
      await call(B, "end_match", { player_token: tokenB });
      const logged = [...spy.mock.calls, ...errSpy.mock.calls].map((c) => c.join(" ")).join("\n");
      expect(logged).toContain('"tool":"create_room"');
      for (const secret of [tokenA, tokenB, "Arjun", "Riya", "SecretStakeText", String(created.data.seat_pin), String(joined.data.seat_pin)]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe("playing rounds over MCP", () => {
  const S = ["मैं दो बार लद्दाख गया हूँ 🏔️", "I have never seen snow in my life", "I can sing every song from DDLJ"];
  const size = (t: string) => Buffer.byteLength(t, "utf8");

  it("plays Two Truths with secrets hidden until the reveal, every response under 2 KB", async () => {
    const { tokenA, tokenB } = await pairUp(A, B, { best_of: 1, stake: "Loser plans the next video date, all of it" });
    const started = await call(A, "start_round", { player_token: tokenA, game: "two_truths" });
    expect(started.data.next_action).toBe("submit");
    const roundId = (started.data.round as Json).round_id as string;

    const notYet = await call(B, "submit", { player_token: tokenB, round_id: roundId, answer: { guess_index: 0 }, player_confirmed: true });
    expect((notYet.data.error as Json).code).toBe("NOT_YOUR_ROLE");
    expect(notYet.data.current).toBeTruthy();

    const owner = await call(A, "submit", {
      player_token: tokenA, round_id: roundId,
      answer: { statements: S, lie_index: 1, story: "Snow? Every winter in Manali!" }, player_confirmed: true,
    });
    expect(owner.data.next_action).toBe("wait");

    const guesserView = await call(B, "get_status", { player_token: tokenB });
    expect(guesserView.data.next_action).toBe("submit");
    expect(guesserView.text).not.toMatch(/Manali|is_lie|lie_?index/);
    const lieNumber = ((owner.data.round as Json).your_statements as Json[]).findIndex((s) => s.is_lie);

    const reveal = await call(B, "submit", { player_token: tokenB, round_id: roundId, answer: { guess_index: lieNumber }, player_confirmed: true });
    expect(reveal.data.status).toBe("ended");
    expect(reveal.text).toContain("Manali");
    expect(reveal.data.say_to_player).toMatch(/caught the lie/);
    expect(reveal.data.say_to_player).toMatch(/Riya wins 1–0/);

    for (const r of [started, owner, guesserView, reveal]) expect(size(r.text)).toBeLessThan(2048);
  });

  it("requires player_confirmed: true", async () => {
    const { tokenA } = await pairUp(A, B);
    const started = await call(A, "start_round", { player_token: tokenA, game: "two_truths" });
    const res = await call(A, "submit", {
      player_token: tokenA, round_id: (started.data.round as Json).round_id,
      answer: { statements: S, lie_index: 0 }, player_confirmed: false,
    });
    expect(res.isError).toBe(true);
  });

  it("plays Same Page; the reveal and the final recap stay under 2 KB", async () => {
    const { tokenA, tokenB } = await pairUp(A, B, { best_of: 1, stake: "x".repeat(60) });
    const started = await call(A, "start_round", { player_token: tokenA, game: "same_page", options: { category: "travel" } });
    const round = started.data.round as Json;
    const prompts = round.prompts as Json[];
    expect(prompts).toHaveLength(5);
    const answers = (mine: string, guess: string) => prompts.map((p) => ({ prompt_id: p.prompt_id, mine, guess }));

    const first = await call(A, "submit", { player_token: tokenA, round_id: round.round_id, answer: { answers: answers("a", "b") }, player_confirmed: true });
    expect(first.data.next_action).toBe("wait");
    const waiting = await call(B, "get_status", { player_token: tokenB });
    expect(waiting.data.next_action).toBe("submit");
    expect((waiting.data.round as Json).partner_submitted).toBe(true);

    const last = await call(B, "submit", { player_token: tokenB, round_id: round.round_id, answer: { answers: answers("b", "a") }, player_confirmed: true });
    expect(last.data.status).toBe("ended");
    expect(((last.data.round as Json).results as Json[])).toHaveLength(5);
    expect(size(last.text)).toBeLessThan(2048);

    const seenByA = await call(A, "get_status", { player_token: tokenA });
    expect(seenByA.data.status).toBe("ended");
    expect(size(seenByA.text)).toBeLessThan(2048);
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("returns the current view with ROUND_IN_PROGRESS", async () => {
    const { tokenA, tokenB } = await pairUp(A, B);
    await call(A, "start_round", { player_token: tokenA, game: "same_page" });
    const res = await call(B, "start_round", { player_token: tokenB });
    expect((res.data.error as Json).code).toBe("ROUND_IN_PROGRESS");
    expect(((res.data.current as Json).round as Json).game).toBe("same_page");
  });
});
