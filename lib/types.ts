import type { ObjectId } from "mongodb";

export type Seat = 1 | 2;
export type SeatKey = "1" | "2";
export type RoomStatus = "waiting" | "active" | "ended";
export type RoomMode = "live" | "turns";
export type GameId = "two_truths" | "same_page";
export type RoundPhase = "setup" | "collecting" | "revealed";

export interface SeatDoc {
  seat: Seat;
  nickname: string;
  tokenHash: string;
  pinHash: string;
  joinedAt: Date;
  lastSeenAt: Date;
}

export interface MatchDoc {
  bestOf: 1 | 3 | 5;
  score: Record<SeatKey, number>;
  /** Number of the current (or last) round; 0 before the first round. */
  roundNo: number;
  /** Seat that won the match, "tie", or null while it is running. */
  winner: Seat | "tie" | null;
}

export interface RoundResult {
  /** Seat that won the round, or null for a draw. */
  winnerSeat: Seat | null;
  /** One warm line describing what happened, e.g. "Riya spotted the lie". */
  line: string;
  /** Game-specific reveal details shown to both seats. */
  reveal: Record<string, unknown>;
}

export interface RoundDoc {
  id: string;
  game: GameId;
  phase: RoundPhase;
  ownerSeat: Seat | null;
  /** Game state. Secret parts are stripped by the game's viewFor before anything is returned. */
  data: Record<string, unknown>;
  submissions: Record<SeatKey, unknown | null>;
  startedAt: Date;
  deadlineAt: Date;
  result: RoundResult | null;
}

export interface HistoryEntry {
  roundNo: number;
  game: GameId;
  winnerSeat: Seat | null;
  line: string;
  /** Fun stat for the recap, e.g. Same Page match rate. */
  stat?: { kind: "match_rate"; same: number; total: number };
  /** A conversation starter the recap may repeat, e.g. "Ask Arjun for the story behind statement 2". */
  starter?: string;
}

export interface RecapDoc {
  score: Record<SeatKey, number>;
  winner: Seat | "tie" | null;
  reason: "finished" | "quit" | "left";
  endedBySeat: Seat | null;
  lines: string[];
  stake: string | null;
}

export interface RoomDoc {
  _id: ObjectId;
  code: string;
  status: RoomStatus;
  mode: RoomMode;
  seats: SeatDoc[];
  seatCount: number;
  stake: string | null;
  match: MatchDoc;
  round: RoundDoc | null;
  history: HistoryEntry[];
  /** Same Page prompt ids already dealt in this room, so none repeat. */
  usedPromptIds: string[];
  recap: RecapDoc | null;
  recapSeen: Record<SeatKey, boolean>;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** When the TTL index deletes this room. */
  expireAt: Date;
  /** created + ROOM_MAX_HOURS: expireAt never goes past this. */
  hardExpireAt: Date;
}

export interface RateLimitDoc {
  key: string;
  count: number;
  expireAt: Date;
}

export function seatKey(seat: Seat): SeatKey {
  return seat === 1 ? "1" : "2";
}

export function otherSeat(seat: Seat): Seat {
  return seat === 1 ? 2 : 1;
}
