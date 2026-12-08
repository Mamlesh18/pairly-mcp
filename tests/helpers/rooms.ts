import { ObjectId } from "mongodb";
import type { RoomDoc, RoundDoc } from "@/lib/types";

/** An in-memory active room for pure (no database) tests. */
export function makeRoom(overrides: Partial<RoomDoc> = {}): RoomDoc {
  const t = new Date("2026-12-08T10:00:00Z");
  return {
    _id: new ObjectId(),
    code: "K7QF2M",
    status: "active",
    mode: "live",
    seats: [
      { seat: 1, nickname: "Arjun", tokenHash: "a".repeat(64), pinHash: "b".repeat(64), joinedAt: t, lastSeenAt: t },
      { seat: 2, nickname: "Riya", tokenHash: "c".repeat(64), pinHash: "d".repeat(64), joinedAt: t, lastSeenAt: t },
    ],
    seatCount: 2,
    stake: null,
    match: { bestOf: 3, score: { "1": 0, "2": 0 }, roundNo: 1, winner: null },
    round: null,
    history: [],
    usedPromptIds: [],
    recap: null,
    recapSeen: { "1": false, "2": false },
    version: 1,
    createdAt: t,
    updatedAt: t,
    expireAt: new Date(t.getTime() + 30 * 60_000),
    hardExpireAt: new Date(t.getTime() + 24 * 3600_000),
    ...overrides,
  };
}

export function makeRound(overrides: Partial<RoundDoc>): RoundDoc {
  const t = new Date("2026-12-08T10:00:00Z");
  return {
    id: "r1",
    game: "two_truths",
    phase: "setup",
    ownerSeat: 1,
    data: {},
    submissions: { "1": null, "2": null },
    startedAt: t,
    deadlineAt: new Date("2099-01-01T00:00:00Z"),
    result: null,
    ...overrides,
  };
}
