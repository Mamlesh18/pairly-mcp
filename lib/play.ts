import { GameError } from "./errors";
import type { PlayerContext } from "./rooms";
import type { GameId, RoomDoc } from "./types";

/** Round flow. Filled in by milestone 5 (games). */

export interface StartRoundInput {
  game?: GameId;
  options?: { category?: string };
  replaceStuck: boolean;
}

export async function startRound(_ctx: PlayerContext, _input: StartRoundInput): Promise<RoomDoc> {
  throw new GameError("SERVER_ERROR", "Games are arriving in the next update.");
}

export async function submitAnswer(_ctx: PlayerContext, _roundId: string, _answer: unknown): Promise<RoomDoc> {
  throw new GameError("SERVER_ERROR", "Games are arriving in the next update.");
}
