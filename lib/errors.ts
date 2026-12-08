export type ErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_EXPIRED"
  | "ROOM_ENDED"
  | "INVALID_TOKEN"
  | "NOT_YOUR_ROLE"
  | "ROUND_IN_PROGRESS"
  | "ALREADY_SUBMITTED"
  | "STALE_ROUND"
  | "INVALID_ANSWER"
  | "RATE_LIMITED"
  | "CONFLICT_RETRY"
  | "SERVER_ERROR";

/** Player-friendly default messages. Callers may pass a more specific one. */
export const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  ROOM_NOT_FOUND: "I couldn't find that game. Check the code with your partner.",
  ROOM_FULL: "That game already has two players.",
  ROOM_EXPIRED: "That game timed out. Start a new one.",
  ROOM_ENDED: "That game has finished.",
  INVALID_TOKEN:
    "I lost track of your seat. Rejoin with the room code and your 4-digit PIN. If the game already finished or timed out, start a new one.",
  NOT_YOUR_ROLE: "It's not your turn for that.",
  ROUND_IN_PROGRESS: "A round is already running.",
  ALREADY_SUBMITTED: "You've already answered this round. Answers are final.",
  STALE_ROUND: "That round is over. Here's the current one.",
  INVALID_ANSWER: "That answer doesn't fit this game.",
  RATE_LIMITED: "Too many tries. Wait 10 minutes.",
  CONFLICT_RETRY: "Something clashed. Try that again.",
  SERVER_ERROR: "The game server is having trouble, try again in a minute.",
};

/**
 * An expected game outcome that the tool layer turns into an isError result.
 * `details` carries extra, already-safe data for the caller (e.g. the recap or the current view).
 */
export class GameError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = "GameError";
    this.code = code;
    this.details = details;
  }
}

export function isGameError(err: unknown): err is GameError {
  return err instanceof GameError;
}
