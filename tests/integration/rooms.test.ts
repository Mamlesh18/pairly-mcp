import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb, rateLimitsCollection, roomsCollection } from "@/lib/db";
import { GameError } from "@/lib/errors";
import { generateRoomCode, hashToken } from "@/lib/ids";
import {
  createRoom,
  endMatch,
  joinRoom,
  markRecapSeen,
  mutateRoom,
  rejoinRoom,
  resolvePlayer,
  roomDeps,
  sanitizeNickname,
  sanitizeStake,
} from "@/lib/rooms";
import { advanceClock, resetClock } from "@/lib/time";

const MIN = 60_000;
const HOUR = 60 * MIN;

async function expectCode(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(GameError);
  expect((err as GameError).code).toBe(code);
  return err as GameError;
}

async function pair(opts: Parameters<typeof createRoom>[0] = {}) {
  const a = await createRoom({ nickname: "Arjun", ...opts });
  const b = await joinRoom({ roomCode: a.room.code, nickname: "Riya" });
  return { a, b };
}

beforeEach(async () => {
  resetClock();
  roomDeps.generateRoomCode = generateRoomCode;
  await (await roomsCollection()).deleteMany({});
  await (await rateLimitsCollection()).deleteMany({});
});

afterEach(() => resetClock());

afterAll(async () => {
  await (await getDb()).dropDatabase();
  await closeDb();
});

describe("input cleaning", () => {
  it.each([
    ["  Arjun  ", 1, "Arjun"],
    ["", 1, "Player 1"],
    [undefined, 2, "Player 2"],
    ["❤️❤️❤️", 2, "Player 2"],
    ["   ", 1, "Player 1"],
    ["A very long nickname that keeps going", 1, "A very long nickname"],
    ["Riya ❤️", 2, "Riya ❤️"],
    ["प्रिया", 2, "प्रिया"],
    ["Ar\u0000jun​", 1, "Arjun"],
  ] as const)("nickname %j for seat %i -> %j", (input, seat, expected) => {
    expect(sanitizeNickname(input, seat)).toBe(expected);
  });

  it("caps stakes at 60 characters and drops empty ones", () => {
    expect(sanitizeStake("  ")).toBeNull();
    expect(sanitizeStake(undefined)).toBeNull();
    expect(Array.from(sanitizeStake("x".repeat(100))!)).toHaveLength(60);
  });
});

describe("createRoom", () => {
  it("returns a code, token and PIN and stores only hashes", async () => {
    const { room, token, pin, seat } = await createRoom({ nickname: "Arjun", stake: "Loser plans the next date" });
    expect(seat).toBe(1);
    expect(room.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(pin).toMatch(/^\d{4}$/);

    const stored = await (await roomsCollection()).findOne({ _id: room._id });
    expect(stored).toMatchObject({ status: "waiting", mode: "live", seatCount: 1, stake: "Loser plans the next date" });
    expect(stored!.match).toEqual({ bestOf: 3, score: { "1": 0, "2": 0 }, roundNo: 0, winner: null });
    const raw = JSON.stringify(stored);
    expect(raw).not.toContain(token);
    expect(raw).not.toContain(`"${pin}"`);
    expect(stored!.seats[0].tokenHash).toBe(hashToken(token));
  });

  it("expires a waiting room 15 minutes after creation and caps life at 24 hours", async () => {
    const { room } = await createRoom({ nickname: "A" });
    expect(room.expireAt.getTime() - room.createdAt.getTime()).toBe(15 * MIN);
    expect(room.hardExpireAt.getTime() - room.createdAt.getTime()).toBe(24 * HOUR);
  });

  it("retries with a fresh code when the code is already taken", async () => {
    await createRoom({ nickname: "A" }); // ensures indexes
    const codes = ["TAKEN2", "TAKEN2", "FRESH3"];
    roomDeps.generateRoomCode = () => codes.shift()!;
    const first = await createRoom({ nickname: "A" });
    expect(first.room.code).toBe("TAKEN2");
    const second = await createRoom({ nickname: "B" });
    expect(second.room.code).toBe("FRESH3");
  });

  it("gives up after 5 collisions", async () => {
    await createRoom({ nickname: "A" });
    roomDeps.generateRoomCode = () => "SAME22";
    await createRoom({ nickname: "A" });
    await expectCode(createRoom({ nickname: "B" }), "SERVER_ERROR");
  });
});

describe("joinRoom", () => {
  it("fills seat 2, locks the room and gives a different PIN", async () => {
    const { a, b } = await pair();
    expect(b.seat).toBe(2);
    expect(b.room.status).toBe("active");
    expect(b.room.seatCount).toBe(2);
    expect(b.pin).not.toBe(a.pin);
    expect(b.token).not.toBe(a.token);
    expect(b.room.seats.map((s) => s.nickname)).toEqual(["Arjun", "Riya"]);
  });

  it.each(["k7qf2m", " K7Q-F2M ", "k7q f2m"])("accepts the code typed as %j", async (typed) => {
    roomDeps.generateRoomCode = () => "K7QF2M";
    await createRoom({ nickname: "A" });
    const b = await joinRoom({ roomCode: typed, nickname: "B" });
    expect(b.room.code).toBe("K7QF2M");
  });

  it("rejects a third player without revealing who is inside", async () => {
    const { a } = await pair();
    const err = await expectCode(joinRoom({ roomCode: a.room.code, nickname: "Eve" }), "ROOM_FULL");
    expect(err.message).not.toMatch(/Arjun|Riya/);
    expect(err.details).toBeUndefined();
  });

  it("lets exactly one of two simultaneous joins in", async () => {
    for (let i = 0; i < 5; i++) {
      const a = await createRoom({ nickname: "A" });
      const results = await Promise.allSettled([
        joinRoom({ roomCode: a.room.code, nickname: "B" }),
        joinRoom({ roomCode: a.room.code, nickname: "C" }),
        joinRoom({ roomCode: a.room.code, nickname: "D" }),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const full = results.filter(
        (r) => r.status === "rejected" && (r.reason as GameError).code === "ROOM_FULL",
      );
      expect(ok).toHaveLength(1);
      expect(full).toHaveLength(2);
      const stored = await (await roomsCollection()).findOne({ _id: a.room._id });
      expect(stored!.seats).toHaveLength(2);
    }
  });

  it("returns ROOM_NOT_FOUND for an unknown or malformed code", async () => {
    await expectCode(joinRoom({ roomCode: "ZZZZZZ", nickname: "B" }), "ROOM_NOT_FOUND");
    await expectCode(joinRoom({ roomCode: "abc", nickname: "B" }), "ROOM_NOT_FOUND");
  });

  it("returns ROOM_EXPIRED after 15 minutes and deletes the room, before the TTL monitor does", async () => {
    const a = await createRoom({ nickname: "A" });
    advanceClock(15 * MIN + 1000);
    await expectCode(joinRoom({ roomCode: a.room.code, nickname: "B" }), "ROOM_EXPIRED");
    expect(await (await roomsCollection()).findOne({ _id: a.room._id })).toBeNull();
  });

  it("allows the same nickname twice and joining your own room from a second chat", async () => {
    const a = await createRoom({ nickname: "Sam" });
    const b = await joinRoom({ roomCode: a.room.code, nickname: "Sam" });
    expect(b.room.seats.map((s) => s.nickname)).toEqual(["Sam", "Sam"]);
  });

  it("sets the live idle expiry when the room becomes active", async () => {
    const { b } = await pair();
    expect(b.room.expireAt.getTime() - b.room.updatedAt.getTime()).toBe(30 * MIN);
  });

  it("uses a 12-hour idle window in turn-based mode", async () => {
    const { b } = await pair({ mode: "turns" });
    expect(b.room.expireAt.getTime() - b.room.updatedAt.getTime()).toBe(12 * HOUR);
  });
});

describe("resolvePlayer", () => {
  it("finds each seat from its token", async () => {
    const { a, b } = await pair();
    expect((await resolvePlayer(a.token)).seat).toBe(1);
    expect((await resolvePlayer(b.token)).seat).toBe(2);
  });

  it("rejects invented or malformed tokens", async () => {
    await pair();
    await expectCode(resolvePlayer("made-up-token-made-up-token-made-up-12345"), "INVALID_TOKEN");
    await expectCode(resolvePlayer(""), "INVALID_TOKEN");
    await expectCode(resolvePlayer(undefined), "INVALID_TOKEN");
    await expectCode(resolvePlayer("x".repeat(500)), "INVALID_TOKEN");
  });

  it("refreshes the idle expiry on every call in an active room", async () => {
    const { a } = await pair();
    advanceClock(20 * MIN);
    const ctx = await resolvePlayer(a.token);
    const stored = await (await roomsCollection()).findOne({ _id: ctx.room._id });
    expect(stored!.expireAt.getTime()).toBe(ctx.room.expireAt.getTime());
    advanceClock(20 * MIN); // 40 min after join, but only 20 after last activity
    await expect(resolvePlayer(a.token)).resolves.toMatchObject({ seat: 1 });
  });

  it("expires an idle live room after 30 minutes and deletes it", async () => {
    const { a } = await pair();
    advanceClock(30 * MIN + 1000);
    await expectCode(resolvePlayer(a.token), "ROOM_EXPIRED");
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("never lets activity push a room past its 24-hour cap", async () => {
    const { a } = await pair({ mode: "turns" });
    for (let i = 0; i < 3; i++) {
      advanceClock(6 * HOUR);
      await resolvePlayer(a.token); // 6h, 12h, 18h: each pushes expiry to min(now+12h, cap)
    }
    advanceClock(5 * HOUR);
    const ctx = await resolvePlayer(a.token); // 23h: still alive, expiry clamped to the cap
    expect(ctx.room.expireAt.getTime()).toBe(ctx.room.hardExpireAt.getTime());
    advanceClock(1 * HOUR + 1000); // just over 24h since creation
    await expectCode(resolvePlayer(a.token), "ROOM_EXPIRED");
  });

  it("does not extend a waiting room", async () => {
    const a = await createRoom({ nickname: "A" });
    advanceClock(10 * MIN);
    await resolvePlayer(a.token);
    advanceClock(5 * MIN + 1000);
    await expectCode(resolvePlayer(a.token), "ROOM_EXPIRED");
  });
});

describe("rejoinRoom", () => {
  it("issues a new token for the PIN's seat and voids the old one", async () => {
    const { a, b } = await pair();
    const re = await rejoinRoom({ roomCode: a.room.code.toLowerCase(), seatPin: b.pin });
    expect(re.seat).toBe(2);
    expect(re.token).not.toBe(b.token);
    await expectCode(resolvePlayer(b.token), "INVALID_TOKEN");
    expect((await resolvePlayer(re.token)).seat).toBe(2);
    expect((await resolvePlayer(a.token)).seat).toBe(1);
  });

  it("rejects a wrong PIN", async () => {
    const { a, b } = await pair();
    const wrong = ["0000", "0001", "0002"].find((p) => p !== a.pin && p !== b.pin)!;
    await expectCode(rejoinRoom({ roomCode: a.room.code, seatPin: wrong }), "INVALID_TOKEN");
    expect((await resolvePlayer(a.token)).seat).toBe(1); // old token untouched
  });

  it("locks rejoin for 10 minutes after 5 wrong PINs, even for the right PIN", async () => {
    const { a, b } = await pair();
    const wrongs = ["0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777"].filter(
      (p) => p !== a.pin && p !== b.pin,
    );
    for (let i = 0; i < 5; i++) {
      await expectCode(rejoinRoom({ roomCode: a.room.code, seatPin: wrongs[i] }), "INVALID_TOKEN");
    }
    await expectCode(rejoinRoom({ roomCode: a.room.code, seatPin: a.pin }), "RATE_LIMITED");

    advanceClock(10 * MIN + 1000);
    await expect(rejoinRoom({ roomCode: a.room.code, seatPin: a.pin })).resolves.toMatchObject({ seat: 1 });
  });

  it("counts wrong PINs per room", async () => {
    const one = await pair();
    const two = await pair();
    const bad = ["0000", "1111", "2222", "3333", "4444", "5555", "6666", "7777"].filter(
      (p) => ![one.a.pin, one.b.pin].includes(p),
    );
    for (let i = 0; i < 5; i++) {
      await rejoinRoom({ roomCode: one.a.room.code, seatPin: bad[i] }).catch(() => undefined);
    }
    await expect(rejoinRoom({ roomCode: two.a.room.code, seatPin: two.a.pin })).resolves.toMatchObject({ seat: 1 });
  });

  it("treats junk PIN input as a wrong PIN", async () => {
    const { a } = await pair();
    await expectCode(rejoinRoom({ roomCode: a.room.code, seatPin: "12a4" }), "INVALID_TOKEN");
  });
});

describe("mutateRoom", () => {
  it("applies concurrent changes without losing any, or reports CONFLICT_RETRY", async () => {
    const { a } = await pair();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        mutateRoom(a.room._id, () => ({ update: { $inc: { "match.score.1": 1 } }, result: null })),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    for (const r of results) {
      if (r.status === "rejected") expect((r.reason as GameError).code).toBe("CONFLICT_RETRY");
    }
    const stored = await (await roomsCollection()).findOne({ _id: a.room._id });
    expect(stored!.match.score["1"]).toBe(ok);
    expect(ok).toBeGreaterThan(0);
  });

  it("passes on a GameError thrown by the change", async () => {
    const { a } = await pair();
    await expectCode(
      mutateRoom(a.room._id, () => {
        throw new GameError("NOT_YOUR_ROLE");
      }),
      "NOT_YOUR_ROLE",
    );
  });
});

describe("ending a match", () => {
  it("deletes a room that never got a partner", async () => {
    const a = await createRoom({ nickname: "A" });
    const res = await endMatch(await resolvePlayer(a.token), "quit");
    expect(res).toEqual({ deleted: true, recap: null });
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("writes the recap, shows it to the caller, and deletes the room once both have seen it", async () => {
    const { a, b } = await pair({ stake: "Loser makes chai" });
    const res = await endMatch(await resolvePlayer(a.token), "quit");
    expect(res.deleted).toBe(false);
    expect(res.recap!.reason).toBe("quit");
    expect(res.recap!.stake).toBe("Loser makes chai");
    expect(res.recap!.lines.join(" ")).toContain("Loser makes chai");

    const stored = await (await roomsCollection()).findOne({ _id: a.room._id });
    expect(stored).toMatchObject({ status: "ended", recapSeen: { "1": true, "2": false } });
    expect(stored!.expireAt.getTime() - stored!.updatedAt.getTime()).toBe(10 * MIN);

    // The partner's next call finds the ended room with its recap.
    const ctxB = await resolvePlayer(b.token);
    expect(ctxB.room.status).toBe("ended");
    expect(ctxB.room.recap).toEqual(res.recap);
    expect(await markRecapSeen(ctxB.room._id, 2)).toEqual({ deleted: true });
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
    await expectCode(resolvePlayer(b.token), "INVALID_TOKEN");
  });

  it("says the game finished if only one player saw the recap and 10 minutes passed", async () => {
    const { a, b } = await pair();
    await endMatch(await resolvePlayer(a.token), "finished");
    advanceClock(10 * MIN + 1000);
    const err = await expectCode(resolvePlayer(b.token), "ROOM_NOT_FOUND");
    expect(err.message).toMatch(/finished/);
    expect(await (await roomsCollection()).countDocuments()).toBe(0);
  });

  it("lets only one of two simultaneous end_match calls end it; the other gets ROOM_ENDED with the recap", async () => {
    const { a, b } = await pair();
    const [ca, cb] = await Promise.all([resolvePlayer(a.token), resolvePlayer(b.token)]);
    const results = await Promise.allSettled([endMatch(ca, "quit"), endMatch(cb, "finished")]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const ended = results.filter(
      (r) => r.status === "rejected" && (r.reason as GameError).code === "ROOM_ENDED",
    );
    expect(ok).toHaveLength(1);
    expect(ended).toHaveLength(1);
    const err = (ended[0] as PromiseRejectedResult).reason as GameError;
    expect(err.details?.recap).toBeTruthy();
  });

  it("builds a winner recap with the best moment, match rate, starter and stake", async () => {
    const { a } = await pair({ stake: "Loser plans the next video date" });
    await (await roomsCollection()).updateOne(
      { _id: a.room._id },
      {
        $set: {
          "match.score": { "1": 2, "2": 1 },
          history: [
            { roundNo: 1, game: "two_truths", winnerSeat: 1, line: "Arjun fooled Riya", starter: "Ask Arjun about Goa" },
            { roundNo: 2, game: "same_page", winnerSeat: 2, line: "Riya read Arjun's mind", stat: { kind: "match_rate", same: 3, total: 5 } },
            { roundNo: 3, game: "two_truths", winnerSeat: 1, line: "Riya fell for the lie" },
          ],
        },
      },
    );
    const res = await endMatch(await resolvePlayer(a.token), "finished");
    expect(res.recap!.winner).toBe(1);
    expect(res.recap!.lines).toEqual([
      "Arjun wins 2–1!",
      "Best moment: Riya fell for the lie",
      "You picked the same answer on 3 of 5 would-you-rathers.",
      "Talk about it: Ask Arjun about Goa",
      'Stake: "Loser plans the next video date". That one\'s on Riya.',
    ]);
  });
});
