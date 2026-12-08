/**
 * End-to-end: two separate MCP clients (two "chats") play a full best-of-3 over HTTP.
 *
 *   npm run dev                      # or: npm run build && npm start
 *   npm run test:e2e                 # defaults to http://localhost:3000/api/mcp
 *   npm run test:e2e -- https://<your-app>.vercel.app/api/mcp
 *
 * Exits non-zero on the first failed check. Cleans up after itself (the match ends and is deleted).
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON is fine in this script
type Json = Record<string, any>;
const url = new URL(process.argv[2] ?? "http://localhost:3000/api/mcp");
let checks = 0;

function check(cond: unknown, what: string): void {
  checks++;
  if (!cond) {
    console.error(`FAIL: ${what}`);
    process.exit(1);
  }
}

async function chat(name: string): Promise<Client> {
  const c = new Client({ name, version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(url));
  return c;
}

async function call(c: Client, name: string, args: Json = {}): Promise<{ data: Json; text: string; isError: boolean }> {
  const res = (await c.callTool({ name, arguments: args })) as Json;
  const text: string = res.content?.[0]?.text ?? "";
  check(Buffer.byteLength(text, "utf8") < 2048, `${name} response under 2 KB (was ${Buffer.byteLength(text)})`);
  return { data: (res.structuredContent ?? {}) as Json, text, isError: !!res.isError };
}

const STATEMENTS: Record<number, string[]> = {
  1: ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"],
  2: ["Main ek baar train miss kar chuki hoon", "I have never eaten a mango", "I can whistle any Bollywood song 🎶"],
};

async function main() {
  const t0 = Date.now();
  const arjun = await chat("arjun-chat");
  const riya = await chat("riya-chat");
  const chats: Record<number, Client> = { 1: arjun, 2: riya };

  const { tools } = await arjun.listTools();
  check(tools.length === 9, "nine tools listed");
  check(arjun.getServerVersion()?.name === "pairly-mcp", "server is pairly-mcp");

  // Pairing
  const created = await call(arjun, "create_room", { nickname: "Arjun", stake: "Loser plans the next video date" });
  check(!created.isError && created.data.status === "waiting", "room created");
  const code: string = created.data.room_code;
  check(!created.text.split("\n")[0].includes(created.data.player_token), "token not shown to player");

  const waitForJoin = call(arjun, "wait_for_partner", { player_token: created.data.player_token, timeout_seconds: 20 });
  const joined = await call(riya, "join_room", { room_code: code.toLowerCase().replace(/(...)/, "$1-"), nickname: "Riya" });
  check(!joined.isError && joined.data.status === "active", "partner joined with a messy code");
  const woke = await waitForJoin;
  check(woke.data.changed === true && woke.data.status === "active", "wait_for_partner woke on join");
  const tokens: Record<number, string> = { 1: created.data.player_token, 2: joined.data.player_token };

  const third = await call(await chat("eve-chat"), "join_room", { room_code: code, nickname: "Eve" });
  check(third.isError && third.data.error.code === "ROOM_FULL", "third player refused");

  // Rejoin from a "new chat"
  const re = await call(await chat("riya-new-chat"), "rejoin_room", { room_code: code, seat_pin: joined.data.seat_pin });
  check(!re.isError && re.data.player_token !== tokens[2], "rejoin issued a new token");
  const old = await call(riya, "get_status", { player_token: tokens[2] });
  check(old.isError && old.data.error.code === "INVALID_TOKEN", "old token voided");
  tokens[2] = re.data.player_token;

  // Play until the match ends (at most 3 rounds), alternating who starts.
  let ended: Json | null = null;
  for (let n = 1; n <= 3 && !ended; n++) {
    const starter = n % 2 === 1 ? 1 : 2;
    const started = await call(chats[starter], "start_round", { player_token: tokens[starter] });
    check(!started.isError, `round ${n} started`);
    const round = started.data.round;
    console.log(`round ${n}: ${round.game_name}`);

    if (round.game === "two_truths") {
      const owner: number = round.your_role === "owner" ? starter : starter === 1 ? 2 : 1;
      const guesser = owner === 1 ? 2 : 1;
      const wrote = await call(chats[owner], "submit", {
        player_token: tokens[owner], round_id: round.round_id,
        answer: { statements: STATEMENTS[owner], lie_index: 1, story: "The real story is better" }, player_confirmed: true,
      });
      check(!wrote.isError && wrote.data.next_action === "wait", "owner submitted statements");

      const sees = await call(chats[guesser], "get_status", { player_token: tokens[guesser] });
      check(sees.data.next_action === "submit", "guesser is asked to guess");
      check(!/is_lie|lie_index|real story/.test(sees.text), "guesser cannot see the lie or story before the reveal");
      const shown: string[] = sees.data.round.statements.map((s: Json) => s.partner_text);
      check([...shown].sort().join() === [...STATEMENTS[owner]].sort().join(), "guesser sees the owner's statements");

      // Owner waits in parallel (live mode) while the guesser answers wrongly on purpose in round 1.
      const ownerWait = call(chats[owner], "wait_for_partner", { player_token: tokens[owner], timeout_seconds: 20 });
      const lieIdx = shown.indexOf(STATEMENTS[owner][1]);
      const guess = n === 1 ? (lieIdx + 1) % 3 : lieIdx;
      const g = await call(chats[guesser], "submit", { player_token: tokens[guesser], round_id: round.round_id, answer: { guess_index: guess }, player_confirmed: true });
      check(!g.isError && g.data.round?.phase === "revealed", "guess revealed the round");
      check(g.text.includes("The real story is better"), "story revealed");
      const w = await ownerWait;
      check(w.data.changed === true && w.data.round?.phase === "revealed", "owner's wait woke on the reveal");

      if (g.data.status === "ended") {
        // Both have now seen the recap (guesser via submit, owner via wait), so the room is already deleted.
        check(w.data.status === "ended", "owner saw the final reveal and recap");
        ended = g.data;
      } else {
        const again = await call(chats[guesser], "submit", { player_token: tokens[guesser], round_id: round.round_id, answer: { guess_index: (guess + 1) % 3 }, player_confirmed: true });
        check(again.isError && again.data.error.code === "ALREADY_SUBMITTED", "answers are final");
      }
    } else {
      const prompts: Json[] = round.prompts;
      check(prompts.length === 5, "five prompts dealt");
      const answers = (mine: string, guess: string) => prompts.map((p) => ({ prompt_id: p.prompt_id, mine, guess }));
      const [r1, r2] = await Promise.all([
        call(arjun, "submit", { player_token: tokens[1], round_id: round.round_id, answer: { answers: answers("a", "b") }, player_confirmed: true }),
        call(riya, "submit", { player_token: tokens[2], round_id: round.round_id, answer: { answers: answers("b", "a") }, player_confirmed: true }),
      ]);
      check(!r1.isError && !r2.isError, "both Same Page answers accepted at the same moment");
      const s = await call(arjun, "get_status", { player_token: tokens[1] });
      check(s.data.round?.phase === "revealed" || s.data.status === "ended", "Same Page revealed once both answered");
      check(s.data.rounds_played === n || s.data.status === "ended", "exactly one reveal");
      if (s.data.status === "ended") ended = s.data;
    }
    if (ended) {
      console.log(`  match over: ${ended.recap?.result === "you_won" ? "you won" : ended.recap?.result}`);
    } else {
      const status = await call(arjun, "get_status", { player_token: tokens[1] });
      console.log(`  score: Arjun ${status.data.score.you} – Riya ${status.data.score.partner}`);
      if (status.data.status === "ended") ended = status.data;
    }
  }

  // If the match didn't end on its own (e.g. 1-1-draw), end it.
  if (!ended) {
    const e = await call(arjun, "end_match", { player_token: tokens[1], reason: "finished" });
    ended = e.data;
  }
  check(ended?.status === "ended", "match ended");
  console.log("recap:\n  " + String(ended?.say_to_player ?? "").split("\n").join("\n  "));
  check(String(ended?.say_to_player).includes("Loser plans the next video date"), "recap repeats the stake");

  // Both see the recap; then the room is gone.
  for (const seat of [1, 2]) await call(chats[seat], "get_status", { player_token: tokens[seat] });
  const gone = await call(arjun, "get_status", { player_token: tokens[1] });
  check(gone.isError && gone.data.error.code === "INVALID_TOKEN", "room deleted after both saw the recap");

  console.log(`PASS: ${checks} checks in ${((Date.now() - t0) / 1000).toFixed(1)}s against ${url.href}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
