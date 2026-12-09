import { afterAll, describe, expect, it } from "vitest";
import { closeDb, getDb, roomsCollection } from "@/lib/db";
import { GameError } from "@/lib/errors";
import { isMatchOver, startRound, submitAnswer } from "@/lib/play";
import { createRoom, endMatch, joinRoom, markRecapSeen, resolvePlayer } from "@/lib/rooms";
import { advanceClock, resetClock } from "@/lib/time";
import type { RoomDoc, Seat } from "@/lib/types";
import { viewFor } from "@/lib/views";

/**
 * Randomised play: many matches, random (sometimes wrong, sometimes concurrent) moves by both
 * players, with the game's invariants checked after every step. Seeded, so a failure names the
 * seed and step to replay.
 */

const SEED = Number(process.env.SIM_SEED ?? 20261209);
const MATCHES = Number(process.env.SIM_MATCHES ?? 40);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STATEMENTS = ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"];

function checkInvariants(room: RoomDoc, where: string) {
  const ctx = `${where} (seed ${SEED})`;
  expect(room.seats.length, ctx).toBeLessThanOrEqual(2);
  expect(room.seatCount, ctx).toBe(room.seats.length);
  const played = room.history.length;
  expect(room.match.score["1"] + room.match.score["2"], ctx).toBeLessThanOrEqual(played);
  expect(played, ctx).toBeLessThanOrEqual(room.match.bestOf);
  room.history.forEach((h, i) => {
    if (i > 0) expect(h.roundNo, ctx).toBeGreaterThan(room.history[i - 1].roundNo);
  });
  if (room.status === "active") {
    expect(isMatchOver(room.match.score, played, room.match.bestOf), ctx).toBe(false);
    if (room.round) expect(room.round.id, ctx).toBe(`r${room.match.roundNo}`);
  }
  if (room.status === "ended") expect(room.recap, ctx).toBeTruthy();
  if (room.round && room.round.phase !== "revealed") {
    expect(room.round.result, ctx).toBeNull();
    // Before a reveal, neither seat's view may hold the other's secrets.
    for (const seat of [1, 2] as Seat[]) {
      const v = JSON.stringify(viewFor(room, seat));
      expect(v, ctx).not.toMatch(/tokenHash|pinHash|submissions/);
      if (room.round.game === "two_truths" && room.round.ownerSeat !== seat) {
        expect(v, ctx).not.toMatch(/is_lie|lieIndex|"lie_index"|"story"/);
      }
      if (room.round.game === "same_page") expect(v, ctx).not.toContain('"results"');
    }
  }
  // Prompts never repeat within a room.
  expect(new Set(room.usedPromptIds).size, ctx).toBe(room.usedPromptIds.length);
}

afterAll(async () => {
  resetClock();
  await (await getDb()).dropDatabase();
  await closeDb();
});

describe("randomised play", () => {
  it(`plays ${MATCHES} random matches without breaking any rule`, async () => {
    const rand = rng(SEED);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
    const unexpected: string[] = [];
    let steps = 0;
    let finished = 0;
    const seenCodes = new Set<string>();

    for (let m = 0; m < MATCHES; m++) {
      resetClock();
      const a = await createRoom({ nickname: "Arjun", mode: pick(["live", "turns"] as const), bestOf: pick([1, 3, 5] as const) });
      const b = await joinRoom({ roomCode: a.room.code, nickname: pick(["Riya", "Arjun", ""]) });
      const tokens: Record<Seat, string> = { 1: a.token, 2: b.token };
      const roomId = a.room._id;

      for (let step = 0; step < 60; step++) {
        steps++;
        const room = await (await roomsCollection()).findOne({ _id: roomId });
        if (!room || room.status === "ended") break;
        const seat: Seat = rand() < 0.5 ? 1 : 2;
        const round = room.round;

        const act = async (s: Seat): Promise<unknown> => {
          const ctx = await resolvePlayer(tokens[s]);
          const r = rand();
          if (!round || round.phase === "revealed" || r < 0.05) {
            if (r < 0.02) return endMatch(ctx, pick(["finished", "quit"] as const));
            return startRound(ctx, {
              game: rand() < 0.3 ? undefined : pick(["two_truths", "same_page"] as const),
              options: { category: pick(["food", "travel", "us", "silly", "deep", "mix"]) },
              replaceStuck: rand() < 0.5,
            });
          }
          if (r < 0.08) {
            advanceClock((room.mode === "live" ? 6 : 13 * 60) * 60_000); // let the round get stuck
            return startRound(ctx, { replaceStuck: true });
          }
          const roundId = r < 0.12 ? "r0" : round.id; // sometimes a stale id
          if (round.game === "two_truths") {
            const owner = round.ownerSeat === s;
            const wrongRole = rand() < 0.15;
            if (owner !== wrongRole) {
              return submitAnswer(ctx, roundId, {
                statements: rand() < 0.1 ? ["same", "same", "same"] : STATEMENTS,
                lie_index: Math.floor(rand() * 3),
              });
            }
            return submitAnswer(ctx, roundId, { guess_index: Math.floor(rand() * (rand() < 0.1 ? 5 : 3)) });
          }
          const prompts = round.data.prompts as { id: string }[];
          const answers = prompts.map((p) => ({ prompt_id: p.id, mine: pick(["a", "b"]), guess: pick(["a", "b"]) }));
          return submitAnswer(ctx, roundId, { answers: rand() < 0.1 ? answers.slice(1) : answers });
        };

        // Sometimes both players act at the same instant.
        const moves = rand() < 0.3 ? [act(1), act(2)] : [act(seat)];
        for (const res of await Promise.allSettled(moves)) {
          if (res.status === "rejected") {
            if (res.reason instanceof GameError) seenCodes.add(res.reason.code);
            else unexpected.push(`match ${m} step ${step}: ${String(res.reason)}`);
          }
        }
        const after = await (await roomsCollection()).findOne({ _id: roomId });
        if (after) checkInvariants(after, `match ${m} step ${step}`);
      }

      const end = await (await roomsCollection()).findOne({ _id: roomId });
      if (end?.status === "ended") {
        finished++;
        await markRecapSeen(roomId, 1);
        await markRecapSeen(roomId, 2);
        expect(await (await roomsCollection()).countDocuments({ _id: roomId })).toBe(0);
      }
    }

    expect(unexpected, `unexpected errors (seed ${SEED})`).toEqual([]);
    expect(finished).toBeGreaterThan(MATCHES / 2);
    // The random moves should have exercised the main rejection paths.
    for (const code of ["NOT_YOUR_ROLE", "STALE_ROUND", "INVALID_ANSWER"]) expect([...seenCodes]).toContain(code);
    console.info(`simulation: ${MATCHES} matches, ${steps} steps, ${finished} finished, codes seen: ${[...seenCodes].sort().join(", ")}`);
  }, 240_000);
});
