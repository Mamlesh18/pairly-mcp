import { z } from "zod";
import { GameError } from "../errors";
import { secureShuffle } from "../ids";
import { displayName, partnerLabel } from "../names";
import type { RoomDoc, RoundDoc, Seat } from "../types";
import { otherSeat, seatKey } from "../types";
import type { RoundPresentation, RoundView } from "../views";
import type { GameModule, RevealOutcome, SubmitOutcome } from "./types";

/**
 * Two Truths and a Lie. The owner writes three statements and marks the lie; the server
 * shuffles them and remaps the lie's index; the partner guesses. Owner alternates by round.
 *
 * round.data after the owner submits:
 *   statements: string[3] (shuffled)   lieIndex: number (SECRET until reveal)
 *   story: string | null (SECRET until reveal)   collectingAt: Date   guessedAt?: Date
 */

const chars = (s: string) => Array.from(s).length;
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim();

const OWNER_EXAMPLE = {
  statements: ["I've been to Ladakh twice", "I can't swim", "I once met a cricketer"],
  lie_index: 1,
  story: "optional one-line story",
};
const GUESS_EXAMPLE = { guess_index: 0 };

const ownerSchema = z.object({
  statements: z.array(z.string()).length(3),
  lie_index: z.number().int().min(0).max(2),
  story: z.string().optional(),
});
const guessSchema = z.object({ guess_index: z.number().int().min(0).max(2) });

function invalid(message: string, example: unknown): never {
  throw new GameError("INVALID_ANSWER", message, { example_answer: example });
}

interface OwnerSubmission {
  statements: string[];
  lie_index: number;
  story: string | null;
}

function normalizeOwner(answer: unknown): OwnerSubmission {
  const parsed = ownerSchema.safeParse(answer);
  if (!parsed.success) {
    invalid("Send three statements and which one is the lie (lie_index 0, 1 or 2).", OWNER_EXAMPLE);
  }
  const statements = parsed.data.statements.map(clean);
  for (const s of statements) {
    if (chars(s) < 3 || chars(s) > 140) invalid("Each statement needs 3 to 140 characters.", OWNER_EXAMPLE);
  }
  const lowered = new Set(statements.map((s) => s.toLowerCase()));
  if (lowered.size !== 3) invalid("The three statements must all be different.", OWNER_EXAMPLE);
  const story = parsed.data.story ? clean(parsed.data.story) : "";
  if (chars(story) > 140) invalid("Keep the story to 140 characters.", OWNER_EXAMPLE);
  return { statements, lie_index: parsed.data.lie_index, story: story || null };
}

function normalizeGuess(answer: unknown): { guess_index: number } {
  const parsed = guessSchema.safeParse(answer);
  if (!parsed.success) invalid("Send the number of the statement you think is the lie: guess_index 0, 1 or 2.", GUESS_EXAMPLE);
  return { guess_index: parsed.data.guess_index };
}

function inSeconds(n: number): string {
  return n === 1 ? "1 second" : `${n} seconds`;
}

function roleOf(round: RoundDoc, seat: Seat): "owner" | "guesser" {
  return round.ownerSeat === seat ? "owner" : "guesser";
}

function baseView(room: RoomDoc, round: RoundDoc, seat: Seat): RoundView {
  const me = seatKey(seat);
  const them = seatKey(otherSeat(seat));
  return {
    round_id: round.id,
    game: round.game,
    game_name: "Two Truths and a Lie",
    phase: round.phase,
    your_role: roleOf(round, seat),
    you_submitted: round.submissions[me] !== null,
    partner_submitted: round.submissions[them] !== null,
    deadline_at: round.deadlineAt.toISOString(),
  };
}

export const twoTruths: GameModule = {
  id: "two_truths",

  start(_room, roundNo) {
    // Seat 1 owns odd rounds, seat 2 owns even rounds.
    const ownerSeat: Seat = roundNo % 2 === 1 ? 1 : 2;
    return { phase: "setup", ownerSeat, data: {} };
  },

  submit(room, round, seat, answer, at): SubmitOutcome {
    const role = roleOf(round, seat);
    const owner = displayName(room, round.ownerSeat as Seat);
    if (round.phase === "setup") {
      if (role !== "owner") {
        throw new GameError("NOT_YOUR_ROLE", `${owner} is still writing their statements. Your guess comes next.`);
      }
      const sub = normalizeOwner(answer);
      const order = secureShuffle([0, 1, 2]);
      return {
        submission: { ...sub },
        dataPatch: {
          statements: order.map((i) => sub.statements[i]),
          lieIndex: order.indexOf(sub.lie_index),
          story: sub.story,
          collectingAt: at,
        },
        nextPhase: "collecting",
      };
    }
    if (round.phase === "collecting") {
      if (role !== "guesser") {
        const guesser = displayName(room, otherSeat(round.ownerSeat as Seat));
        throw new GameError("NOT_YOUR_ROLE", `Your statements are in. Now ${guesser} guesses which one is the lie.`);
      }
      return { submission: normalizeGuess(answer), dataPatch: { guessedAt: at } };
    }
    throw new GameError("STALE_ROUND");
  },

  normalize(round, seat, answer) {
    try {
      return roleOf(round, seat) === "owner" ? { ...normalizeOwner(answer) } : { ...normalizeGuess(answer) };
    } catch {
      return null;
    }
  },

  isComplete(round) {
    return round.submissions["1"] !== null && round.submissions["2"] !== null;
  },

  reveal(room, round): RevealOutcome {
    const ownerSeat = round.ownerSeat as Seat;
    const guesserSeat = otherSeat(ownerSeat);
    const data = round.data as {
      statements: string[];
      lieIndex: number;
      story: string | null;
      collectingAt?: Date;
      guessedAt?: Date;
    };
    const guess = (round.submissions[seatKey(guesserSeat)] as { guess_index: number }).guess_index;
    const correct = guess === data.lieIndex;
    const owner = displayName(room, ownerSeat);
    const guesser = displayName(room, guesserSeat);

    const rawSecs =
      data.collectingAt && data.guessedAt
        ? Math.round((new Date(data.guessedAt).getTime() - new Date(data.collectingAt).getTime()) / 1000)
        : null;
    // Only worth mentioning when it was quick.
    const seconds = correct && rawSecs !== null && rawSecs <= 60 ? Math.max(rawSecs, 1) : null;
    let line: string;
    if (correct) {
      line = seconds !== null ? `${guesser} caught the lie in ${inSeconds(seconds)}!` : `${guesser} spotted the lie!`;
    } else {
      line = `${owner} fooled ${guesser}!`;
    }

    // A conversation starter about a true statement: the one the guesser wrongly picked, or the first true one.
    const trueIdx = correct ? [0, 1, 2].find((i) => i !== data.lieIndex)! : guess;
    const starter = correct
      ? `Ask ${owner} for the story behind statement ${trueIdx + 1}.`
      : `${guesser} thought statement ${trueIdx + 1} was made up. Ask ${owner} for the story behind it.`;

    return {
      winnerSeat: correct ? guesserSeat : ownerSeat,
      line,
      reveal: { lie_index: data.lieIndex, guess_index: guess, correct, seconds },
      starter,
    };
  },

  present(room, seat): RoundPresentation {
    const round = room.round as RoundDoc;
    const view = baseView(room, round, seat);
    const role = roleOf(round, seat);
    const partner = partnerLabel(room, seat);
    const data = round.data as { statements?: string[]; lieIndex?: number; story?: string | null };

    if (round.phase === "setup") {
      if (role === "owner") {
        view.answer_format = { statements: ["…", "…", "…"], lie_index: "0-2", story: "optional" };
        return {
          view,
          next_action: "submit",
          say_to_player: `Your turn! Tell me three things about yourself: two true, one made up. Then tell me which one is the lie. You can add a one-line story behind it for the reveal.`,
        };
      }
      return { view, next_action: "wait", say_to_player: `${partner} is writing their three statements. Get ready to spot the lie!` };
    }

    const statements = data.statements ?? [];
    if (round.phase === "collecting") {
      if (role === "owner") {
        view.your_statements = statements.map((text, i) => ({ number: i + 1, text, is_lie: i === data.lieIndex }));
        return { view, next_action: "wait", say_to_player: `Your statements are in, shuffled. Waiting for ${partner}'s guess.` };
      }
      // Guesser: statements are the partner's words. No lie index, no story.
      view.statements = statements.map((text, i) => ({ guess_index: i, number: i + 1, partner_text: text }));
      view.answer_format = { guess_index: "0 for statement 1, 1 for statement 2, 2 for statement 3" };
      return {
        view,
        next_action: "submit",
        say_to_player: `${partner} wrote three statements (shown below as partner_text, numbered 1 to 3). Two are true, one is a lie. Which one is the lie?`,
      };
    }

    // Revealed: both seats see everything.
    const result = round.result;
    const reveal = (result?.reveal ?? {}) as {
      lie_index?: number;
      guess_index?: number;
      correct?: boolean;
      seconds?: number | null;
    };
    const ownerView = role === "owner";
    view.statements = statements.map((text, i) => ({
      number: i + 1,
      ...(ownerView ? { text } : { partner_text: text }),
      is_lie: i === reveal.lie_index,
      guessed: i === reveal.guess_index,
    }));
    if (data.story) view[ownerView ? "your_story" : "partner_story"] = ownerView ? data.story : { partner_text: data.story };
    view.correct = reveal.correct;
    delete view.deadline_at;
    delete view.you_submitted;
    delete view.partner_submitted;
    const lieNo = (reveal.lie_index ?? 0) + 1;
    const guessNo = (reveal.guess_index ?? 0) + 1;
    // Personal wording: "you" for the viewer, the nickname for the partner.
    const quick = reveal.seconds ? ` in ${inSeconds(reveal.seconds)}` : "";
    let outcome: string;
    if (ownerView) {
      outcome = reveal.correct
        ? `${partner} caught your lie${quick}! Point to ${partner}.`
        : `${partner} picked statement ${guessNo}, so you fooled them! Point to you.`;
    } else {
      outcome = reveal.correct
        ? `You caught the lie${quick}! Point to you.`
        : `You picked statement ${guessNo}, so ${partner} fooled you! Point to ${partner}.`;
    }
    return { view, next_action: "start_round", say_to_player: `Statement ${lieNo} was the lie. ${outcome}` };
  },
};
