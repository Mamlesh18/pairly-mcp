import type { GameId } from "../types";

/** What list_games shows. Game logic modules plug in alongside this in milestone 5. */
export interface GameInfo {
  id: GameId;
  name: string;
  minutes: number;
  rules: string;
}

export const GAME_INFO: Record<GameId, GameInfo> = {
  two_truths: {
    id: "two_truths",
    name: "Two Truths and a Lie",
    minutes: 2,
    rules:
      "One player writes three statements about themselves, two true and one false. The partner guesses which one is the lie.",
  },
  same_page: {
    id: "same_page",
    name: "Same Page",
    minutes: 3,
    rules:
      "Both players get the same five would-you-rather questions, pick their own answer and guess their partner's. Most correct guesses wins.",
  },
};

export const GAME_IDS = Object.keys(GAME_INFO) as GameId[];

import type { GameModule } from "./types";
import { twoTruths } from "./two-truths";
import { samePage } from "./same-page";

/** Game logic by id. Adding a game: one module plus one line here (and one GAME_INFO entry). */
export const GAMES: Record<GameId, GameModule> = {
  two_truths: twoTruths,
  same_page: samePage,
};
