import { MongoServerError, ObjectId, type UpdateFilter } from "mongodb";
import { config } from "./config";
import { rateLimitsCollection, roomsCollection } from "./db";
import { GameError } from "./errors";
import {
  generatePlayerToken,
  generateRoomCode,
  generateSeatPin,
  hashPin,
  hashToken,
  hashesEqual,
  normalizeRoomCode,
} from "./ids";
import { ensureIndexes } from "./indexes";
import { buildRecap } from "./recap";
import { addHours, addMinutes, now } from "./time";
import type { RecapDoc, RoomDoc, RoomMode, Seat, SeatDoc } from "./types";
import { seatKey } from "./types";

/** Swappable for tests (e.g. to force code collisions). */
export const roomDeps = { generateRoomCode };

export const WAITING_MINUTES = 15;
export const TURNS_IDLE_HOURS = 12;
export const ENDED_MINUTES = 10;
export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MINUTES = 10;
const CODE_ATTEMPTS = 5;
const MUTATE_ATTEMPTS = 3;

const FINISHED_MESSAGE = "That game has finished. Start a new one whenever you like.";

// ---------- input cleaning ----------

/** Trim, drop control characters, cap at 20 characters; fall back to "Player N" if nothing readable is left. */
export function sanitizeNickname(input: string | undefined | null, seat: Seat): string {
  const cleaned = (input ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const capped = Array.from(cleaned).slice(0, 20).join("").trim();
  if (!/[\p{L}\p{N}]/u.test(capped)) return `Player ${seat}`;
  return capped;
}

export function sanitizeStake(input: string | undefined | null): string | null {
  const cleaned = (input ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return Array.from(cleaned).slice(0, 60).join("").trim();
}

// ---------- expiry ----------

/** expireAt for an active room after activity at `at`: idle window, capped by the room's hard limit. */
export function activeExpireAt(room: Pick<RoomDoc, "mode" | "hardExpireAt">, at: Date): Date {
  const idle =
    room.mode === "live" ? addMinutes(at, config.roomIdleMinutes) : addHours(at, TURNS_IDLE_HOURS);
  return idle.getTime() < room.hardExpireAt.getTime() ? idle : room.hardExpireAt;
}

export function isExpired(room: Pick<RoomDoc, "expireAt">, at: Date = now()): boolean {
  return room.expireAt.getTime() <= at.getTime();
}

/**
 * The TTL monitor runs about once a minute and may lag, so every read checks expiry itself.
 * Deletes the room and throws the right error.
 */
async function rejectExpired(room: RoomDoc): Promise<never> {
  const rooms = await roomsCollection();
  await rooms.deleteOne({ _id: room._id, expireAt: { $lte: now() } });
  if (room.status === "ended") throw new GameError("ROOM_NOT_FOUND", FINISHED_MESSAGE);
  throw new GameError("ROOM_EXPIRED");
}

// ---------- create / join / rejoin ----------

export interface CreateRoomInput {
  nickname?: string;
  mode?: RoomMode;
  bestOf?: 1 | 3 | 5;
  stake?: string;
}

export interface SeatGrant {
  room: RoomDoc;
  seat: Seat;
  token: string;
  pin: string;
}

function isDuplicateKey(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === 11000;
}

export async function createRoom(input: CreateRoomInput): Promise<SeatGrant> {
  await ensureIndexes();
  const rooms = await roomsCollection();
  const t = now();
  const _id = new ObjectId();
  const token = generatePlayerToken();
  const pin = generateSeatPin();
  const seat1: SeatDoc = {
    seat: 1,
    nickname: sanitizeNickname(input.nickname, 1),
    tokenHash: hashToken(token),
    pinHash: hashPin(_id.toHexString(), pin),
    joinedAt: t,
    lastSeenAt: t,
  };
  const base: Omit<RoomDoc, "code"> = {
    _id,
    status: "waiting",
    mode: input.mode ?? "live",
    seats: [seat1],
    seatCount: 1,
    stake: sanitizeStake(input.stake),
    match: { bestOf: input.bestOf ?? 3, score: { "1": 0, "2": 0 }, roundNo: 0, winner: null },
    round: null,
    history: [],
    usedPromptIds: [],
    recap: null,
    recapSeen: { "1": false, "2": false },
    version: 1,
    createdAt: t,
    updatedAt: t,
    expireAt: addMinutes(t, WAITING_MINUTES),
    hardExpireAt: addHours(t, config.roomMaxHours),
  };

  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const room: RoomDoc = { ...base, code: roomDeps.generateRoomCode() };
    try {
      await rooms.insertOne(room);
      return { room, seat: 1, token, pin };
    } catch (err) {
      if (isDuplicateKey(err)) continue;
      throw err;
    }
  }
  throw new GameError("SERVER_ERROR", "I couldn't make a game code just now. Try again.");
}

export async function joinRoom(input: { roomCode: string; nickname?: string }): Promise<SeatGrant> {
  await ensureIndexes();
  const rooms = await roomsCollection();
  const code = normalizeRoomCode(input.roomCode);
  if (code.length !== 6) throw new GameError("ROOM_NOT_FOUND");

  const existing = await rooms.findOne({ code });
  if (!existing) throw new GameError("ROOM_NOT_FOUND");
  if (isExpired(existing)) await rejectExpired(existing);
  if (existing.status === "ended") throw new GameError("ROOM_NOT_FOUND", FINISHED_MESSAGE);
  // A full room says nothing about who is inside.
  if (existing.status !== "waiting" || existing.seatCount !== 1) throw new GameError("ROOM_FULL");

  const t = now();
  const roomId = existing._id.toHexString();
  const token = generatePlayerToken();
  let pin = generateSeatPin();
  // Seat PINs within a room must differ, or rejoin could not tell the seats apart.
  while (hashesEqual(hashPin(roomId, pin), existing.seats[0].pinHash)) pin = generateSeatPin();

  const seat2: SeatDoc = {
    seat: 2,
    nickname: sanitizeNickname(input.nickname, 2),
    tokenHash: hashToken(token),
    pinHash: hashPin(roomId, pin),
    joinedAt: t,
    lastSeenAt: t,
  };

  // The filter is the lock: only one join can move a room from waiting/1 seat to active/2 seats.
  const updated = await rooms.findOneAndUpdate(
    { _id: existing._id, status: "waiting", seatCount: 1, expireAt: { $gt: t } },
    {
      $push: { seats: seat2 },
      $set: { status: "active", seatCount: 2, updatedAt: t, expireAt: activeExpireAt(existing, t) },
      $inc: { version: 1 },
    },
    { returnDocument: "after" },
  );
  if (updated) return { room: updated, seat: 2, token, pin };

  const after = await rooms.findOne({ _id: existing._id });
  if (!after || isExpired(after)) throw new GameError("ROOM_EXPIRED");
  throw new GameError("ROOM_FULL");
}

async function pinLocked(key: string, t: Date): Promise<boolean> {
  const limits = await rateLimitsCollection();
  const doc = await limits.findOne({ key, expireAt: { $gt: t } });
  return !!doc && doc.count >= PIN_MAX_FAILS;
}

async function recordPinFailure(key: string, t: Date): Promise<void> {
  const limits = await rateLimitsCollection();
  // Clear a counter whose window passed but that the TTL monitor has not removed yet.
  await limits.deleteOne({ key, expireAt: { $lte: t } });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await limits.updateOne(
        { key },
        { $inc: { count: 1 }, $setOnInsert: { expireAt: addMinutes(t, PIN_LOCK_MINUTES) } },
        { upsert: true },
      );
      return;
    } catch (err) {
      if (!isDuplicateKey(err)) throw err; // two concurrent upserts: retry as an update
    }
  }
}

/** Issues a fresh token for the seat whose PIN matches. The old token stops working. */
export async function rejoinRoom(input: { roomCode: string; seatPin: string }): Promise<Omit<SeatGrant, "pin">> {
  await ensureIndexes();
  const rooms = await roomsCollection();
  const code = normalizeRoomCode(input.roomCode);
  if (code.length !== 6) throw new GameError("ROOM_NOT_FOUND");

  const room = await rooms.findOne({ code });
  if (!room) throw new GameError("ROOM_NOT_FOUND");
  if (isExpired(room)) await rejectExpired(room);

  const t = now();
  const key = `pin:${room._id.toHexString()}`;
  if (await pinLocked(key, t)) throw new GameError("RATE_LIMITED");

  const pin = String(input.seatPin ?? "").trim();
  const pinHash = /^\d{4}$/.test(pin) ? hashPin(room._id.toHexString(), pin) : null;
  const seat = pinHash ? room.seats.find((s) => hashesEqual(s.pinHash, pinHash)) : undefined;
  if (!seat) {
    await recordPinFailure(key, t);
    throw new GameError(
      "INVALID_TOKEN",
      "That PIN doesn't match a seat in this game. Check the 4-digit PIN you got when you joined.",
    );
  }

  const token = generatePlayerToken();
  const set: Record<string, unknown> = {
    "seats.$.tokenHash": hashToken(token),
    "seats.$.lastSeenAt": t,
    updatedAt: t,
  };
  if (room.status === "active") set.expireAt = activeExpireAt(room, t);

  const updated = await rooms.findOneAndUpdate(
    { _id: room._id, "seats.seat": seat.seat },
    { $set: set, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
  if (!updated) throw new GameError("ROOM_EXPIRED");
  return { room: updated, seat: seat.seat, token };
}

// ---------- identifying the caller ----------

export interface PlayerContext {
  room: RoomDoc;
  seat: Seat;
}

/**
 * Finds the room and seat for a player token, enforcing expiry.
 * Activity in an active room pushes its idle expiry forward.
 */
export async function resolvePlayer(token: unknown): Promise<PlayerContext> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) {
    throw new GameError("INVALID_TOKEN");
  }
  await ensureIndexes();
  const rooms = await roomsCollection();
  const tokenHash = hashToken(token.trim());
  const room = await rooms.findOne({ "seats.tokenHash": tokenHash });
  if (!room) throw new GameError("INVALID_TOKEN");
  const seatDoc = room.seats.find((s) => hashesEqual(s.tokenHash, tokenHash));
  if (!seatDoc) throw new GameError("INVALID_TOKEN");
  if (isExpired(room)) await rejectExpired(room);

  if (room.status === "active") {
    const t = now();
    const expireAt = activeExpireAt(room, t);
    // Not a game-state change, so no version bump: it never makes a concurrent move retry.
    await rooms.updateOne(
      { _id: room._id, status: "active", "seats.seat": seatDoc.seat },
      { $set: { "seats.$.lastSeenAt": t, expireAt } },
    );
    room.expireAt = expireAt;
    seatDoc.lastSeenAt = t;
  }
  return { room, seat: seatDoc.seat };
}

// ---------- safe concurrent changes ----------

export interface Mutation<T> {
  update: UpdateFilter<RoomDoc>;
  result: T;
}

/**
 * Optimistic update: read the room, let `fn` decide the change, write it only if nobody else
 * changed the room in between (version check). Retries up to 3 times, then CONFLICT_RETRY.
 * `fn` may throw a GameError to reject the change.
 */
export async function mutateRoom<T>(
  roomId: ObjectId,
  fn: (room: RoomDoc, at: Date) => Mutation<T>,
): Promise<{ room: RoomDoc; result: T }> {
  const rooms = await roomsCollection();
  for (let attempt = 0; attempt < MUTATE_ATTEMPTS; attempt++) {
    const room = await rooms.findOne({ _id: roomId });
    if (!room) throw new GameError("ROOM_NOT_FOUND", FINISHED_MESSAGE);
    if (isExpired(room)) await rejectExpired(room);

    const t = now();
    const { update, result } = fn(room, t);
    const full: UpdateFilter<RoomDoc> = {
      ...update,
      $set: { ...(update.$set ?? {}), updatedAt: t },
      $inc: { ...(update.$inc ?? {}), version: 1 },
    };
    const updated = await rooms.findOneAndUpdate({ _id: roomId, version: room.version }, full, {
      returnDocument: "after",
    });
    if (updated) return { room: updated, result };
  }
  throw new GameError("CONFLICT_RETRY");
}

// ---------- ending and the recap ----------

/** The $set that ends a match. Shared by end_match and by game scoring when a seat wins. */
export function endedSet(
  room: RoomDoc,
  reason: RecapDoc["reason"],
  bySeat: Seat | null,
  t: Date,
): Record<string, unknown> {
  const recap = buildRecap(room, reason, bySeat);
  return {
    status: "ended",
    recap,
    recapSeen: { "1": false, "2": false },
    "match.winner": recap.winner,
    expireAt: addMinutes(t, ENDED_MINUTES),
  };
}

export type EndResult = { deleted: true; recap: null } | { deleted: boolean; recap: RecapDoc };

/**
 * Ends the match for `seat`. A room still waiting for a partner is simply deleted.
 * Otherwise the recap is written, shown to the caller (marked seen), and the room is
 * deleted once both seats have seen it.
 */
export async function endMatch(ctx: PlayerContext, reason: "finished" | "quit"): Promise<EndResult> {
  const rooms = await roomsCollection();
  if (ctx.room.status === "waiting") {
    const res = await rooms.deleteOne({ _id: ctx.room._id, status: "waiting" });
    if (res.deletedCount === 1) return { deleted: true, recap: null };
  }

  const { room } = await mutateRoom(ctx.room._id, (current, t) => {
    if (current.status === "ended") {
      throw new GameError("ROOM_ENDED", undefined, { recap: current.recap });
    }
    if (current.status === "waiting") {
      // Race with a join is impossible to resolve nicely; treat as ending an unstarted game.
      return { update: { $set: endedSet(current, "quit", ctx.seat, t) }, result: null };
    }
    return { update: { $set: endedSet(current, reason, ctx.seat, t) }, result: null };
  });

  const seen = await markRecapSeen(room._id, ctx.seat);
  return { deleted: seen.deleted, recap: room.recap as RecapDoc };
}

/** Marks that `seat` has seen the recap. Deletes the room as soon as both have. */
export async function markRecapSeen(roomId: ObjectId, seat: Seat): Promise<{ deleted: boolean }> {
  const rooms = await roomsCollection();
  const updated = await rooms.findOneAndUpdate(
    { _id: roomId, status: "ended" },
    { $set: { [`recapSeen.${seatKey(seat)}`]: true } },
    { returnDocument: "after" },
  );
  if (!updated) return { deleted: true };
  if (updated.recapSeen["1"] && updated.recapSeen["2"]) {
    await rooms.deleteOne({ _id: roomId, status: "ended" });
    return { deleted: true };
  }
  return { deleted: false };
}
