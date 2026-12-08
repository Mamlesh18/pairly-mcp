import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, roomsCollection } from "@/lib/db";
import { GameError } from "@/lib/errors";
import { startRound, submitAnswer, STUCK_LINE } from "@/lib/play";
import { createRoom, joinRoom, resolvePlayer } from "@/lib/rooms";
import { advanceClock, resetClock } from "@/lib/time";
import type { RoomDoc, Seat } from "@/lib/types";

const MIN = 60_000;
const HOUR = 60 * MIN;
const S = ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"];

async function pair(opts: Parameters<typeof createRoom>[0] = {}) {
  const a = await createRoom({ nickname: "Arjun", ...opts });
  const b = await joinRoom({ roomCode: a.room.code, nickname: "Riya" });
  return { A: a.token, B: b.token };
}

const ctx = (token: string) => resolvePlayer(token);

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => (e instanceof GameError ? e.code : `OTHER:${String(e)}`),
  );
}

async function load(token: string): Promise<RoomDoc> {
  return (await ctx(token)).room;
}

/** Plays one Two Truths round. `fool` decides whether the guesser picks the lie. */
async function playTwoTruths(tokens: Record<Seat, string>, fool: boolean) {
  const room = await startRound(await ctx(tokens[1]), { game: "two_truths", replaceStuck: false });
  const owner = room.round!.ownerSeat as Seat;
  const guesser: Seat = owner === 1 ? 2 : 1;
  const r1 = await submitAnswer(await ctx(tokens[owner]), room.round!.id, { statements: S, lie_index: 0 });
  const lie = r1.round!.data.lieIndex as number;
  return submitAnswer(await ctx(tokens[guesser]), room.round!.id, { guess_index: fool ? (lie + 1) % 3 : lie });
}

function samePageAnswers(room: RoomDoc, mine: "a" | "b", guess: "a" | "b") {
  const prompts = room.round!.data.prompts as { id: string }[];
  return { answers: prompts.map((p) => ({ prompt_id: p.id, mine, guess })) };
}

beforeEach(async () => {
  resetClock();
  await (await roomsCollection()).deleteMany({});
});

afterAll(async () => {
  await (await getDb()).dropDatabase();
  await closeDb();
});

describe("start_round", () => {
  it("needs a partner first", async () => {
    const a = await createRoom({ nickname: "A" });
    expect(await codeOf(startRound(await ctx(a.token), { replaceStuck: false }))).toBe("NOT_YOUR_ROLE");
  });

  it("starts with Two Truths, seat 1 owning round 1, then alternates games and owners", async () => {
    const { A, B } = await pair({ bestOf: 5 });
    const tokens = { 1: A, 2: B } as const;
    let room = await startRound(await ctx(A), { replaceStuck: false });
    expect(room.round).toMatchObject({ id: "r1", game: "two_truths", phase: "setup", ownerSeat: 1 });
    const r1 = await submitAnswer(await ctx(A), "r1", { statements: S, lie_index: 0 });
    await submitAnswer(await ctx(B), "r1", { guess_index: r1.round!.data.lieIndex as number }); // Riya 1

    room = await startRound(await ctx(B), { replaceStuck: false });
    expect(room.round).toMatchObject({ id: "r2", game: "same_page", phase: "collecting", ownerSeat: null });
    await submitAnswer(await ctx(A), "r2", samePageAnswers(room, "a", "a"));
    await submitAnswer(await ctx(B), "r2", samePageAnswers(room, "a", "a")); // draw

    room = await startRound(await ctx(A), { replaceStuck: false });
    expect(room.round).toMatchObject({ id: "r3", game: "two_truths", ownerSeat: 1 });
    await playTwoTruthsContinue(tokens, room);

    room = await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    expect(room.round).toMatchObject({ id: "r4", game: "two_truths", ownerSeat: 2 });
  });

  async function playTwoTruthsContinue(tokens: Record<Seat, string>, room: RoomDoc) {
    const owner = room.round!.ownerSeat as Seat;
    const r = await submitAnswer(await ctx(tokens[owner]), room.round!.id, { statements: S, lie_index: 0 });
    const lie = r.round!.data.lieIndex as number;
    await submitAnswer(await ctx(tokens[owner === 1 ? 2 : 1]), room.round!.id, { guess_index: (lie + 1) % 3 }); // owner 1
  }

  it("lets exactly one of two simultaneous start_round calls win", async () => {
    const { A, B } = await pair();
    const [ca, cb] = await Promise.all([ctx(A), ctx(B)]);
    const results = await Promise.allSettled([
      startRound(ca, { game: "same_page", replaceStuck: false }),
      startRound(cb, { game: "two_truths", replaceStuck: false }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as GameError).code).toBe("ROUND_IN_PROGRESS");
    expect((await load(A)).match.roundNo).toBe(1);
  });

  it("refuses to start while a round is running", async () => {
    const { A } = await pair();
    await startRound(await ctx(A), { replaceStuck: false });
    expect(await codeOf(startRound(await ctx(A), { replaceStuck: false }))).toBe("ROUND_IN_PROGRESS");
  });

  it("never deals a Same Page prompt twice in one room", async () => {
    const { A, B } = await pair({ bestOf: 5 });
    const seen = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const room = await startRound(await ctx(A), { game: "same_page", replaceStuck: false });
      for (const p of room.round!.data.prompts as { id: string }[]) {
        expect(seen.has(p.id)).toBe(false);
        seen.add(p.id);
      }
      // Seat 1 always guesses right and seat 2 always wrong would end the match early; use draws.
      await submitAnswer(await ctx(A), room.round!.id, samePageAnswers(room, "a", "a"));
      await submitAnswer(await ctx(B), room.round!.id, samePageAnswers(room, "a", "a"));
    }
    expect(seen.size).toBe(20);
  });

  it("uses the chosen category", async () => {
    const { A } = await pair();
    const room = await startRound(await ctx(A), { game: "same_page", options: { category: "deep" }, replaceStuck: false });
    for (const p of room.round!.data.prompts as { id: string }[]) expect(p.id).toMatch(/^deep-/);
  });
});

describe("submit", () => {
  it("rejects answers for an old round id", async () => {
    const { A } = await pair();
    await startRound(await ctx(A), { replaceStuck: false });
    expect(await codeOf(submitAnswer(await ctx(A), "r0", { statements: S, lie_index: 0 }))).toBe("STALE_ROUND");
  });

  it("enforces roles", async () => {
    const { A, B } = await pair();
    await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    expect(await codeOf(submitAnswer(await ctx(B), "r1", { guess_index: 0 }))).toBe("NOT_YOUR_ROLE");
    await submitAnswer(await ctx(A), "r1", { statements: S, lie_index: 0 });
    expect(await codeOf(submitAnswer(await ctx(A), "r1", { guess_index: 0 }))).toBe("ALREADY_SUBMITTED");
  });

  it("treats a retried identical answer as success and a changed one as ALREADY_SUBMITTED", async () => {
    const { A } = await pair();
    const room = await startRound(await ctx(A), { game: "same_page", replaceStuck: false });
    const answer = samePageAnswers(room, "a", "b");
    await submitAnswer(await ctx(A), "r1", answer);
    await expect(submitAnswer(await ctx(A), "r1", answer)).resolves.toBeTruthy();
    const err = (await submitAnswer(await ctx(A), "r1", samePageAnswers(room, "b", "b")).catch((e: unknown) => e)) as GameError;
    expect(err.code).toBe("ALREADY_SUBMITTED");
    expect(err.details?.your_answer).toEqual(answer);
  });

  it("an owner retry after the phase moved on still succeeds", async () => {
    const { A } = await pair();
    await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    const answer = { statements: S, lie_index: 0 };
    await submitAnswer(await ctx(A), "r1", answer);
    await expect(submitAnswer(await ctx(A), "r1", answer)).resolves.toBeTruthy();
  });

  it("reveals exactly once when both submit at the same moment", async () => {
    for (let i = 0; i < 5; i++) {
      await (await roomsCollection()).deleteMany({});
      const { A, B } = await pair();
      const room = await startRound(await ctx(A), { game: "same_page", replaceStuck: false });
      const [ca, cb] = await Promise.all([ctx(A), ctx(B)]);
      const results = await Promise.all([
        submitAnswer(ca, "r1", samePageAnswers(room, "a", "a")),
        submitAnswer(cb, "r1", samePageAnswers(room, "b", "a")),
      ]);
      const final = await load(A);
      expect(final.round!.phase).toBe("revealed");
      expect(final.history).toHaveLength(1);
      expect(final.match.score["1"] + final.match.score["2"]).toBeLessThanOrEqual(1);
      // At least one of the two calls returns the revealed room directly.
      expect(results.some((r) => r.round?.phase === "revealed")).toBe(true);
    }
  });
});

describe("matches", () => {
  it("ends a best-of-3 when a seat reaches 2 points, with a recap", async () => {
    const { A, B } = await pair({ stake: "Loser makes chai" });
    const tokens = { 1: A, 2: B } as const;
    // Round 1: Arjun owns, Riya is fooled -> Arjun 1. Round 2 (Riya owns), Arjun fooled -> Riya 1.
    await playTwoTruths(tokens, true);
    await playTwoTruths(tokens, true);
    let room = await load(A);
    expect(room.match.score).toEqual({ "1": 1, "2": 1 });
    expect(room.status).toBe("active");
    // Round 3: Arjun owns again and fools Riya -> 2-1, match over.
    room = await playTwoTruths(tokens, true);
    expect(room.status).toBe("ended");
    expect(room.match.winner).toBe(1);
    expect(room.recap!.lines[0]).toBe("Arjun wins 2–1!");
    expect(room.recap!.lines.join(" ")).toContain("Loser makes chai");
    expect(room.round!.phase).toBe("revealed");
  });

  it("ends a best-of-1 after one round", async () => {
    const { A, B } = await pair({ bestOf: 1 });
    const room = await playTwoTruths({ 1: A, 2: B }, false);
    expect(room.status).toBe("ended");
    expect(room.match.winner).toBe(2);
  });

  it("calls a level match after all rounds a tie", async () => {
    const { A, B } = await pair();
    for (let i = 0; i < 3; i++) {
      const room = await startRound(await ctx(A), { game: "same_page", replaceStuck: false });
      await submitAnswer(await ctx(A), room.round!.id, samePageAnswers(room, "a", "a"));
      await submitAnswer(await ctx(B), room.round!.id, samePageAnswers(room, "a", "a"));
    }
    const room = (await (await roomsCollection()).findOne({}))!;
    expect(room.status).toBe("ended");
    expect(room.match.winner).toBe("tie");
    expect(room.recap!.lines[0]).toBe("It's a tie, 0–0.");
    expect(room.recap!.lines.join(" ")).toMatch(/same answer on 15 of 15/);
  });
});

describe("stuck rounds", () => {
  it("can be replaced only after the deadline, and count as a draw", async () => {
    const { A, B } = await pair();
    await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    expect(await codeOf(startRound(await ctx(B), { replaceStuck: true }))).toBe("ROUND_IN_PROGRESS");

    advanceClock(5 * MIN + 1000);
    const room = await startRound(await ctx(B), { replaceStuck: true });
    expect(room.history).toEqual([expect.objectContaining({ roundNo: 1, winnerSeat: null, line: STUCK_LINE })]);
    expect(room.round).toMatchObject({ id: "r2", phase: "collecting", game: "same_page" });
    expect(room.match.score).toEqual({ "1": 0, "2": 0 });
  });

  it("ends the match if the stuck round was the last one", async () => {
    const { A, B } = await pair({ bestOf: 1 });
    await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    advanceClock(5 * MIN + 1000);
    const room = await startRound(await ctx(B), { replaceStuck: true });
    expect(room.status).toBe("ended");
    expect(room.recap!.winner).toBe("tie");
  });
});

describe("turn-based mode", () => {
  it("works with answers several hours apart", async () => {
    const { A, B } = await pair({ mode: "turns", bestOf: 1 });
    const room = await startRound(await ctx(A), { game: "two_truths", replaceStuck: false });
    expect(room.round!.deadlineAt.getTime() - Date.now()).toBeGreaterThan(11 * HOUR);
    advanceClock(5 * HOUR);
    const r = await submitAnswer(await ctx(A), "r1", { statements: S, lie_index: 0 });
    advanceClock(9 * HOUR);
    const done = await submitAnswer(await ctx(B), "r1", { guess_index: r.round!.data.lieIndex as number });
    expect(done.status).toBe("ended");
    expect(done.match.winner).toBe(2);
  });
});
