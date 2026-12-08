import { describe, expect, it } from "vitest";
import { PROMPTS, samePage } from "@/lib/games/same-page";
import { twoTruths } from "@/lib/games/two-truths";
import { buildRecap } from "@/lib/recap";
import { toolText } from "@/lib/tools";
import type { HistoryEntry, RoomDoc, RoundDoc } from "@/lib/types";
import { viewFor } from "@/lib/views";
import { makeRoom, makeRound } from "../helpers/rooms";

/**
 * Worst cases for the 2 KB response budget: longest prompts, 20-character names,
 * a 60-character stake, a recap, and the final reveal shown together.
 */
const size = (room: RoomDoc, seat: 1 | 2) => Buffer.byteLength(toolText({ ...viewFor(room, seat, { token: "x".repeat(43) }) }), "utf8");

function worstRoom(): RoomDoc {
  const room = makeRoom({ stake: "s".repeat(60), match: { bestOf: 5, score: { "1": 2, "2": 2 }, roundNo: 5, winner: null } });
  room.seats[0].nickname = "ArjunArjunArjunArjun";
  room.seats[1].nickname = "RiyaRiyaRiyaRiyaRiya";
  return room;
}

function finish(room: RoomDoc, round: RoundDoc, out: ReturnType<typeof samePage.reveal>, earlier: HistoryEntry[]): RoomDoc {
  const entry: HistoryEntry = { roundNo: 5, game: round.game, winnerSeat: out.winnerSeat, line: out.line, stat: out.stat, starter: out.starter };
  const done = { ...room, history: [...earlier, entry], round: { ...round, phase: "revealed" as const, result: { winnerSeat: out.winnerSeat, line: out.line, reveal: out.reveal } } };
  done.match = { ...done.match, score: { "1": 3, "2": 2 } };
  return { ...done, status: "ended", recap: buildRecap(done, "finished", null) };
}

describe("response size", () => {
  const longest = [...PROMPTS].sort((x, y) => y.a.length + y.b.length - (x.a.length + x.b.length)).slice(0, 5);

  it("keeps the final Same Page reveal plus recap under 2 KB with the longest prompts", () => {
    const room = worstRoom();
    const round = makeRound({
      game: "same_page",
      phase: "collecting",
      ownerSeat: null,
      data: { prompts: longest.map((p) => ({ id: p.id, a: p.a, b: p.b })) },
      submissions: {
        "1": { answers: longest.map((p, i) => ({ prompt_id: p.id, mine: i % 2 ? "a" : "b", guess: "a" })) },
        "2": { answers: longest.map((p) => ({ prompt_id: p.id, mine: "a", guess: "b" })) },
      },
    });
    const out = samePage.reveal({ ...room, round }, round);
    const earlier: HistoryEntry[] = [
      { roundNo: 1, game: "two_truths", winnerSeat: 1, line: "ArjunArjunArjunArjun fooled RiyaRiyaRiyaRiyaRiya!", starter: "Ask ArjunArjunArjunArjun for the story behind statement 2." },
      { roundNo: 2, game: "same_page", winnerSeat: 2, line: "x".repeat(80), stat: { kind: "match_rate", same: 2, total: 5 } },
    ];
    const ended = finish(room, round, out, earlier);
    for (const seat of [1, 2] as const) expect(size(ended, seat)).toBeLessThan(2048);
  });

  it("keeps the final Two Truths reveal plus recap under 2 KB with 140-character statements and story", () => {
    const room = worstRoom();
    const S = ["a".repeat(140), "b".repeat(140), "c".repeat(140)];
    const round = makeRound({
      game: "two_truths",
      phase: "collecting",
      ownerSeat: 1,
      data: { statements: S, lieIndex: 1, story: "s".repeat(140) },
      submissions: { "1": { statements: S, lie_index: 1, story: "s".repeat(140) }, "2": { guess_index: 0 } },
    });
    const out = twoTruths.reveal({ ...room, round }, round);
    const ended = finish(room, round, out, []);
    for (const seat of [1, 2] as const) expect(size(ended, seat)).toBeLessThan(2048);
  });

  it("keeps an open Same Page round under 2 KB with the longest prompts", () => {
    const room = worstRoom();
    room.round = makeRound({ game: "same_page", phase: "collecting", ownerSeat: null, data: { prompts: longest.map((p) => ({ id: p.id, a: p.a, b: p.b })) } });
    expect(size(room, 1)).toBeLessThan(2048);
  });
});
