import type { GameId, HistoryEntry, RoomDoc, RoundDoc, RoundPhase, Seat } from "../types";
import type { RoundPresentation } from "../views";

/** What a game's start() decides for a new round. */
export interface RoundStart {
  phase: RoundPhase;
  ownerSeat: Seat | null;
  data: Record<string, unknown>;
  /** Content ids dealt this round, so they never repeat within the room. */
  usedPromptIds?: string[];
}

/** What a valid submission does to the round. */
export interface SubmitOutcome {
  /** Stored as round.submissions[seat]. Must be deterministic for the same answer (retry check). */
  submission: Record<string, unknown>;
  /** Fields merged into round.data (e.g. shuffled statements). */
  dataPatch?: Record<string, unknown>;
  /** Phase to move to after this submission, if it changes. */
  nextPhase?: RoundPhase;
}

/** The reveal: the round winner, the line and per-seat details, plus recap material. */
export interface RevealOutcome {
  winnerSeat: Seat | null;
  line: string;
  reveal: Record<string, unknown>;
  stat?: HistoryEntry["stat"];
  starter?: string;
}

/**
 * Every game implements this. Adding a game means one module plus one registry line.
 * All functions are pure: the play layer does the database work.
 */
export interface GameModule {
  id: GameId;
  start(room: RoomDoc, roundNo: number, options: { category?: string }): RoundStart;
  /**
   * Shape-only normalisation (no phase checks), used to recognise a retried submit:
   * the same answer again is a success, a different one is ALREADY_SUBMITTED. Null if malformed.
   */
  normalize(round: RoundDoc, seat: Seat, answer: unknown): Record<string, unknown> | null;
  /** Validates the answer for this seat and phase. Throws INVALID_ANSWER or NOT_YOUR_ROLE. */
  submit(room: RoomDoc, round: RoundDoc, seat: Seat, answer: unknown, at: Date): SubmitOutcome;
  /** True when every needed submission is in and the round can be revealed. */
  isComplete(round: RoundDoc): boolean;
  reveal(room: RoomDoc, round: RoundDoc): RevealOutcome;
  /** The round as this seat may see it. Must never leak the other seat's secrets before the reveal. */
  present(room: RoomDoc, seat: Seat): RoundPresentation;
}
