import { z } from "zod";
import bank from "../../content/same-page.json";
import { GameError } from "../errors";
import { secureShuffle } from "../ids";
import { displayName, partnerLabel } from "../names";
import type { RoundDoc, Seat } from "../types";
import { otherSeat, seatKey } from "../types";
import type { RoundPresentation, RoundView } from "../views";
import type { GameModule, RevealOutcome } from "./types";

/**
 * Same Page: both players get the same five would-you-rather prompts, pick their own answer
 * and guess the partner's. More correct guesses wins; the match rate is a shared fun stat.
 *
 * round.data: prompts: {id, a, b}[5], category
 * submissions[seat]: { answers: {prompt_id, mine, guess}[5] } in dealt order (SECRET until reveal)
 */

export interface Prompt {
  id: string;
  tag: string;
  a: string;
  b: string;
}

export const PROMPTS: readonly Prompt[] = bank as Prompt[];
export const CATEGORIES = ["food", "travel", "us", "silly", "deep"] as const;
export const PROMPTS_PER_ROUND = 5;

type Pick = "a" | "b";
interface Answer {
  prompt_id: string;
  mine: Pick;
  guess: Pick;
}

const answerSchema = z.object({
  answers: z.array(
    z.object({ prompt_id: z.string(), mine: z.enum(["a", "b"]), guess: z.enum(["a", "b"]) }),
  ),
});

function dealt(round: RoundDoc): { id: string; a: string; b: string }[] {
  return (round.data.prompts as { id: string; a: string; b: string }[]) ?? [];
}

function example(round: RoundDoc) {
  return { answers: dealt(round).map((p) => ({ prompt_id: p.id, mine: "a", guess: "b" })) };
}

/** Deals prompts not yet used in this room, from the category if given, topped up from the rest. */
export function dealPrompts(used: readonly string[], category: string | undefined): Prompt[] {
  const usedSet = new Set(used);
  const fresh = PROMPTS.filter((p) => !usedSet.has(p.id));
  const inCategory = category && category !== "mix" ? fresh.filter((p) => p.tag === category) : fresh;
  const picked = secureShuffle(inCategory).slice(0, PROMPTS_PER_ROUND);
  if (picked.length < PROMPTS_PER_ROUND) {
    const ids = new Set(picked.map((p) => p.id));
    picked.push(...secureShuffle(fresh.filter((p) => !ids.has(p.id))).slice(0, PROMPTS_PER_ROUND - picked.length));
  }
  if (picked.length < PROMPTS_PER_ROUND) throw new GameError("SERVER_ERROR", "I ran out of questions. Start a new game!");
  return picked;
}

function normalizeAnswers(round: RoundDoc, answer: unknown): { answers: Answer[] } {
  const prompts = dealt(round);
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success || parsed.data.answers.length !== prompts.length) {
    throw new GameError(
      "INVALID_ANSWER",
      `Send all ${prompts.length} answers: for each prompt_id, your pick (mine: a or b) and your guess of your partner's pick (guess: a or b).`,
      { example_answer: example(round) },
    );
  }
  const byId = new Map(parsed.data.answers.map((a) => [a.prompt_id.trim(), a]));
  if (byId.size !== prompts.length || prompts.some((p) => !byId.has(p.id))) {
    throw new GameError("INVALID_ANSWER", "Answer each of the five prompts once, using the prompt_ids you were given.", {
      example_answer: example(round),
    });
  }
  return {
    answers: prompts.map((p) => {
      const a = byId.get(p.id)!;
      return { prompt_id: p.id, mine: a.mine, guess: a.guess };
    }),
  };
}

function question(p: { a: string; b: string }): string {
  return `Would you rather ${p.a} or ${p.b}?`;
}

function baseView(round: RoundDoc, seat: Seat): RoundView {
  return {
    round_id: round.id,
    game: round.game,
    game_name: "Same Page",
    phase: round.phase,
    your_role: "player",
    you_submitted: round.submissions[seatKey(seat)] !== null,
    partner_submitted: round.submissions[seatKey(otherSeat(seat))] !== null,
    deadline_at: round.deadlineAt.toISOString(),
  };
}

export const samePage: GameModule = {
  id: "same_page",

  start(room, _roundNo, options) {
    const prompts = dealPrompts(room.usedPromptIds, options.category);
    return {
      phase: "collecting",
      ownerSeat: null,
      data: { prompts: prompts.map((p) => ({ id: p.id, a: p.a, b: p.b })), category: options.category ?? "mix" },
      usedPromptIds: prompts.map((p) => p.id),
    };
  },

  normalize(round, _seat, answer) {
    try {
      return normalizeAnswers(round, answer);
    } catch {
      return null;
    }
  },

  submit(_room, round, _seat, answer) {
    if (round.phase !== "collecting") throw new GameError("STALE_ROUND");
    return { submission: normalizeAnswers(round, answer) };
  },

  isComplete(round) {
    return round.submissions["1"] !== null && round.submissions["2"] !== null;
  },

  reveal(room, round): RevealOutcome {
    const prompts = dealt(round);
    const s1 = (round.submissions["1"] as { answers: Answer[] }).answers;
    const s2 = (round.submissions["2"] as { answers: Answer[] }).answers;
    let right1 = 0;
    let right2 = 0;
    let same = 0;
    const items = prompts.map((p, i) => {
      const r1 = s1[i].guess === s2[i].mine;
      const r2 = s2[i].guess === s1[i].mine;
      if (r1) right1++;
      if (r2) right2++;
      if (s1[i].mine === s2[i].mine) same++;
      return { prompt_id: p.id, picks: { "1": s1[i].mine, "2": s2[i].mine }, guessed_right: { "1": r1, "2": r2 } };
    });

    const n1 = displayName(room, 1);
    const n2 = displayName(room, 2);
    let winnerSeat: Seat | null = null;
    let line: string;
    if (right1 === right2) {
      line = `Neck and neck: you each guessed ${right1} of ${prompts.length} right.`;
    } else {
      winnerSeat = right1 > right2 ? 1 : 2;
      const [w, l, wr, lr] = winnerSeat === 1 ? [n1, n2, right1, right2] : [n2, n1, right2, right1];
      line = `${w} read ${l}'s mind better: ${wr} of ${prompts.length} right, vs ${lr}.`;
    }

    // Surprises for the reveal and the recap.
    const agreeIdx = items.findIndex((it) => it.picks["1"] === it.picks["2"]);
    const splitIdx = items.findIndex((it) => it.picks["1"] !== it.picks["2"]);
    const highlight =
      agreeIdx >= 0 ? `You both picked "${prompts[agreeIdx][items[agreeIdx].picks["1"]]}".` : "You didn't agree on a single one!";
    const starter =
      splitIdx >= 0
        ? `${n1} picked "${prompts[splitIdx][items[splitIdx].picks["1"]]}" and ${n2} picked "${prompts[splitIdx][items[splitIdx].picks["2"]]}". Ask each other why.`
        : undefined;

    return {
      winnerSeat,
      line,
      reveal: { items, right: { "1": right1, "2": right2 }, same, total: prompts.length, highlight },
      stat: { kind: "match_rate", same, total: prompts.length },
      starter,
    };
  },

  present(room, seat): RoundPresentation {
    const round = room.round as RoundDoc;
    const view = baseView(round, seat);
    const partner = partnerLabel(room, seat);
    const prompts = dealt(round);
    const mine = round.submissions[seatKey(seat)] as { answers: Answer[] } | null;

    if (round.phase !== "revealed") {
      if (!mine) {
        view.prompts = prompts.map((p) => ({ prompt_id: p.id, a: p.a, b: p.b }));
        view.answer_format = { answers: [{ prompt_id: "…", mine: "a|b", guess: "a|b" }], count: prompts.length };
        return {
          view,
          next_action: "submit",
          say_to_player: `Five would-you-rathers! For each one, tell me your pick (a or b) and your guess for what ${partner} picked. Ask them one at a time, then I'll lock them in together.`,
        };
      }
      // Own answers only. The partner's stay hidden until both are in.
      view.your_answers = mine.answers.map((a, i) => ({ q: question(prompts[i]), mine: a.mine, guess: a.guess }));
      return { view, next_action: "wait", say_to_player: `Locked in! Waiting for ${partner} to answer.` };
    }

    const me = seatKey(seat);
    const them = seatKey(otherSeat(seat));
    const reveal = round.result?.reveal as {
      items: { picks: Record<string, Pick>; guessed_right: Record<string, boolean> }[];
      right: Record<string, number>;
      same: number;
      total: number;
      highlight: string;
    };
    // Compact on purpose: this view can arrive together with the final recap (2 KB budget).
    const right = (mine: boolean, theirs: boolean) => (mine && theirs ? "both" : mine ? "you" : theirs ? "partner" : "none");
    view.results = reveal.items.map((it, i) => ({
      a: prompts[i].a,
      b: prompts[i].b,
      you: it.picks[me],
      partner: it.picks[them],
      guessed_right: right(it.guessed_right[me], it.guessed_right[them]),
    }));
    delete view.deadline_at;
    delete view.you_submitted;
    delete view.partner_submitted;
    view.your_correct = reveal.right[me];
    view.partner_correct = reveal.right[them];
    view.same_picks = `${reveal.same} of ${reveal.total}`;
    const winner = round.result?.winnerSeat ?? null;
    const verdict = winner === null ? "It's a draw!" : winner === seat ? "You win this round!" : `${partner} wins this round!`;
    return {
      view,
      next_action: "start_round",
      say_to_player: `You guessed ${reveal.right[me]} of ${reveal.total} right, ${partner} guessed ${reveal.right[them]}. ${verdict} You picked the same answer on ${reveal.same} of ${reveal.total}. ${reveal.highlight}`,
    };
  },
};
