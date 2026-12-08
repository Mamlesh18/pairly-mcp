import type { Filter } from "mongodb";
import { roomsCollection } from "./db";
import { GameError } from "./errors";
import { GAMES } from "./games/registry";
import { activeExpireAt, endedSet, type PlayerContext } from "./rooms";
import { addHours, addMinutes, now } from "./time";
import type { GameId, HistoryEntry, RoomDoc, RoundDoc, Seat } from "./types";
import { seatKey } from "./types";

/**
 * Round flow. Every outcome is decided from MongoDB state and server time, never from what an AI claims.
 */

export const LIVE_PHASE_MINUTES = 5;
export const TURNS_PHASE_HOURS = 12;
export const STUCK_LINE = "That round got stuck, so it counts as a draw.";

export function phaseDeadline(mode: RoomDoc["mode"], at: Date): Date {
  return mode === "live" ? addMinutes(at, LIVE_PHASE_MINUTES) : addHours(at, TURNS_PHASE_HOURS);
}

/** A seat has a majority (2 of 3, 3 of 5), or every round has been played. */
export function isMatchOver(score: RoomDoc["match"]["score"], played: number, bestOf: number): boolean {
  const majority = Math.floor(bestOf / 2) + 1;
  return score["1"] >= majority || score["2"] >= majority || played >= bestOf;
}

/** Without a choice, alternate between the launch games, starting with Two Truths. */
export function nextGame(room: RoomDoc): GameId {
  const last = room.round?.game ?? room.history[room.history.length - 1]?.game;
  if (!last) return "two_truths";
  return last === "two_truths" ? "same_page" : "two_truths";
}

export interface StartRoundInput {
  game?: GameId;
  options?: { category?: string };
  replaceStuck: boolean;
}

export async function startRound(ctx: PlayerContext, input: StartRoundInput): Promise<RoomDoc> {
  const rooms = await roomsCollection();
  const room = ctx.room;
  if (room.status === "waiting") {
    throw new GameError("NOT_YOUR_ROLE", `Your partner hasn't joined yet. Send them the code ${room.code}.`);
  }
  if (room.status === "ended") throw new GameError("ROOM_ENDED");

  const t = now();
  const current = room.round;
  const inProgress = !!current && current.phase !== "revealed";
  if (inProgress && !input.replaceStuck) throw new GameError("ROUND_IN_PROGRESS");
  if (inProgress && current.deadlineAt.getTime() > t.getTime()) {
    const mins = Math.ceil((current.deadlineAt.getTime() - t.getTime()) / 60_000);
    throw new GameError(
      "ROUND_IN_PROGRESS",
      `This round isn't stuck yet. If your partner stays quiet, you can replace it in about ${mins} minute${mins === 1 ? "" : "s"}.`,
    );
  }

  // A stuck round becomes a draw. That may itself finish the match.
  const history: HistoryEntry[] = [...room.history];
  if (inProgress) {
    history.push({ roundNo: room.match.roundNo, game: current.game, winnerSeat: null, line: STUCK_LINE });
  }
  const filter: Filter<RoomDoc> = inProgress
    ? { _id: room._id, status: "active", version: room.version }
    : { _id: room._id, status: "active", $or: [{ round: null }, { "round.phase": "revealed" }] };

  if (isMatchOver(room.match.score, history.length, room.match.bestOf)) {
    const set = endedSet({ ...room, history }, "finished", null, t);
    const ended = await rooms.findOneAndUpdate(
      filter,
      { $set: { ...set, history, updatedAt: t }, $inc: { version: 1 } },
      { returnDocument: "after" },
    );
    if (ended) return ended;
    return raceLost(room);
  }

  const roundNo = history.length + 1;
  const gameId = input.game ?? nextGame(room);
  const game = GAMES[gameId];
  if (!game) throw new GameError("INVALID_ANSWER", "Pick two_truths or same_page.");
  const start = game.start({ ...room, history }, roundNo, input.options ?? {});
  const round: RoundDoc = {
    id: `r${roundNo}`,
    game: gameId,
    phase: start.phase,
    ownerSeat: start.ownerSeat,
    data: start.data,
    submissions: { "1": null, "2": null },
    startedAt: t,
    deadlineAt: phaseDeadline(room.mode, t),
    result: null,
  };

  const updated = await rooms.findOneAndUpdate(
    filter,
    {
      $set: {
        round,
        history,
        "match.roundNo": roundNo,
        updatedAt: t,
        expireAt: activeExpireAt(room, t),
      },
      $push: { usedPromptIds: { $each: start.usedPromptIds ?? [] } },
      $inc: { version: 1 },
    },
    { returnDocument: "after" },
  );
  if (updated) return updated;
  return raceLost(room);
}

/** Someone else changed the room first: report what happened. */
async function raceLost(room: RoomDoc): Promise<never> {
  const rooms = await roomsCollection();
  const fresh = await rooms.findOne({ _id: room._id });
  if (!fresh) throw new GameError("ROOM_EXPIRED");
  if (fresh.status === "ended") throw new GameError("ROOM_ENDED");
  throw new GameError("ROUND_IN_PROGRESS", "Your partner just started a round. Here it is.");
}

function sameAnswer(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function submitAnswer(ctx: PlayerContext, roundId: string, answer: unknown): Promise<RoomDoc> {
  const rooms = await roomsCollection();
  const room = ctx.room;
  const seat = ctx.seat;
  const k = seatKey(seat);
  const round = room.round;
  if (room.status !== "active" || !round) {
    throw new GameError("STALE_ROUND", "No round is running right now. Start one!");
  }
  if (round.id !== roundId.trim()) throw new GameError("STALE_ROUND");

  const game = GAMES[round.game];
  const existing = round.submissions[k];
  if (existing !== null) {
    // A retry of the same answer (e.g. after a timeout) succeeds; a changed answer does not.
    const normalized = game.normalize(round, seat, answer);
    if (normalized && sameAnswer(normalized, existing)) return maybeReveal(room);
    throw new GameError("ALREADY_SUBMITTED", undefined, { your_answer: existing });
  }
  if (round.phase === "revealed") throw new GameError("STALE_ROUND");

  const t = now();
  const outcome = game.submit(room, round, seat, answer, t);
  const set: Record<string, unknown> = {
    [`round.submissions.${k}`]: outcome.submission,
    updatedAt: t,
    expireAt: activeExpireAt(room, t),
  };
  for (const [key, value] of Object.entries(outcome.dataPatch ?? {})) set[`round.data.${key}`] = value;
  if (outcome.nextPhase && outcome.nextPhase !== round.phase) {
    set["round.phase"] = outcome.nextPhase;
    set["round.deadlineAt"] = phaseDeadline(room.mode, t);
  }

  // Only this seat's slot is written, and only if it is still empty in this round and phase.
  const updated = await rooms.findOneAndUpdate(
    { _id: room._id, status: "active", "round.id": round.id, "round.phase": round.phase, [`round.submissions.${k}`]: null },
    { $set: set, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
  if (updated) return maybeReveal(updated);

  const fresh = await rooms.findOne({ _id: room._id });
  if (!fresh) throw new GameError("ROOM_EXPIRED");
  if (fresh.status === "ended") throw new GameError("ROOM_ENDED");
  const stored = fresh.round?.id === round.id ? fresh.round.submissions[k] : null;
  if (stored !== null && stored !== undefined) {
    if (sameAnswer(stored, outcome.submission)) return maybeReveal(fresh);
    throw new GameError("ALREADY_SUBMITTED", undefined, { your_answer: stored });
  }
  throw new GameError("STALE_ROUND");
}

/**
 * Reveals the round once both answers are in. The filter on phase makes this happen exactly once,
 * however many callers race here; everyone computes the same result from the same state.
 */
async function maybeReveal(room: RoomDoc): Promise<RoomDoc> {
  const round = room.round;
  if (!round || round.phase === "revealed" || room.status !== "active") return room;
  const game = GAMES[round.game];
  if (!game.isComplete(round)) return room;

  const rooms = await roomsCollection();
  const t = now();
  const out = game.reveal(room, round);
  const score = { ...room.match.score };
  if (out.winnerSeat) score[seatKey(out.winnerSeat as Seat)] += 1;
  const entry: HistoryEntry = { roundNo: room.match.roundNo, game: round.game, winnerSeat: out.winnerSeat, line: out.line };
  if (out.stat) entry.stat = out.stat;
  if (out.starter) entry.starter = out.starter;
  const history = [...room.history, entry];

  const set: Record<string, unknown> = {
    "round.phase": "revealed",
    "round.result": { winnerSeat: out.winnerSeat, line: out.line, reveal: out.reveal },
    "match.score": score,
    history,
    updatedAt: t,
    expireAt: activeExpireAt(room, t),
  };
  if (isMatchOver(score, history.length, room.match.bestOf)) {
    Object.assign(set, endedSet({ ...room, match: { ...room.match, score }, history }, "finished", null, t));
  }

  const updated = await rooms.findOneAndUpdate(
    { _id: room._id, "round.id": round.id, "round.phase": { $ne: "revealed" } },
    { $set: set, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
  return updated ?? (await rooms.findOne({ _id: room._id })) ?? room;
}
