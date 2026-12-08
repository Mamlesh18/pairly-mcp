import { describe, expect, it } from "vitest";
import { GameError } from "@/lib/errors";
import { dealPrompts, PROMPTS, samePage } from "@/lib/games/same-page";
import { twoTruths } from "@/lib/games/two-truths";
import { isMatchOver, nextGame } from "@/lib/play";
import type { RoomDoc, RoundDoc } from "@/lib/types";
import { makeRoom, makeRound } from "../helpers/rooms";

const AT = new Date("2026-12-08T10:00:00Z");
const STATEMENTS = ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"];

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof GameError ? e.code : "OTHER";
  }
}

/** Applies a submission to an in-memory round the way play.ts does. */
function apply(room: RoomDoc, round: RoundDoc, seat: 1 | 2, answer: unknown): RoundDoc {
  const game = round.game === "two_truths" ? twoTruths : samePage;
  const out = game.submit(room, round, seat, answer, AT);
  return {
    ...round,
    data: { ...round.data, ...(out.dataPatch ?? {}) },
    submissions: { ...round.submissions, [String(seat)]: out.submission },
    phase: out.nextPhase ?? round.phase,
  };
}

describe("Two Truths and a Lie", () => {
  const room = makeRoom();

  it("gives ownership to seat 1 on odd rounds and seat 2 on even rounds", () => {
    expect(twoTruths.start(room, 1, {}).ownerSeat).toBe(1);
    expect(twoTruths.start(room, 2, {}).ownerSeat).toBe(2);
    expect(twoTruths.start(room, 3, {}).ownerSeat).toBe(1);
    expect(twoTruths.start(room, 1, {}).phase).toBe("setup");
  });

  it.each([
    ["two statements", { statements: STATEMENTS.slice(0, 2), lie_index: 0 }],
    ["a bad lie index", { statements: STATEMENTS, lie_index: 3 }],
    ["a negative lie index", { statements: STATEMENTS, lie_index: -1 }],
    ["a too-short statement", { statements: ["hi", STATEMENTS[1], STATEMENTS[2]], lie_index: 0 }],
    ["a too-long statement", { statements: ["x".repeat(141), STATEMENTS[1], STATEMENTS[2]], lie_index: 0 }],
    ["duplicates after trimming and lowercasing", { statements: ["I can dance", " i CAN dance ", "I can sing"], lie_index: 0 }],
    ["a long story", { statements: STATEMENTS, lie_index: 0, story: "s".repeat(141) }],
    ["nothing", {}],
    ["a guess instead", { guess_index: 1 }],
  ])("rejects an owner answer with %s", (_label, answer) => {
    const round = makeRound({ phase: "setup", ownerSeat: 1 });
    expect(codeOf(() => twoTruths.submit(room, round, 1, answer, AT))).toBe("INVALID_ANSWER");
  });

  it("gives a valid example with INVALID_ANSWER", () => {
    const round = makeRound({ phase: "setup", ownerSeat: 1 });
    try {
      twoTruths.submit(room, round, 1, { statements: [], lie_index: 0 }, AT);
    } catch (e) {
      expect((e as GameError).details?.example_answer).toMatchObject({ lie_index: expect.any(Number) });
    }
  });

  it("counts length in characters, so Hindi, Hinglish and emojis are fine", () => {
    const round = makeRound({ phase: "setup", ownerSeat: 1 });
    const hindi = ["मुझे चाय बहुत पसंद है", "Maine Goa mein surfing ki 🏄", "मैं कभी ट्रेन में नहीं सोया"];
    expect(codeOf(() => twoTruths.submit(room, round, 1, { statements: hindi, lie_index: 2 }, AT))).toBeNull();
    const emoji = ["🐘".repeat(140), STATEMENTS[1], STATEMENTS[2]];
    expect(codeOf(() => twoTruths.submit(room, round, 1, { statements: emoji, lie_index: 0 }, AT))).toBeNull();
  });

  it("shuffles the statements and remaps the lie so its position tells nothing", () => {
    const positions = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const round = makeRound({ phase: "setup", ownerSeat: 1 });
      const out = twoTruths.submit(room, round, 1, { statements: STATEMENTS, lie_index: 1 }, AT);
      const shuffled = out.dataPatch!.statements as string[];
      const lieIndex = out.dataPatch!.lieIndex as number;
      expect([...shuffled].sort()).toEqual([...STATEMENTS].sort());
      expect(shuffled[lieIndex]).toBe(STATEMENTS[1]);
      positions.add(lieIndex);
      expect(out.nextPhase).toBe("collecting");
    }
    expect(positions).toEqual(new Set([0, 1, 2]));
  });

  it("only lets the owner write and only lets the guesser guess", () => {
    const setup = makeRound({ phase: "setup", ownerSeat: 1 });
    expect(codeOf(() => twoTruths.submit(room, setup, 2, { statements: STATEMENTS, lie_index: 0 }, AT))).toBe("NOT_YOUR_ROLE");
    expect(codeOf(() => twoTruths.submit(room, setup, 2, { guess_index: 0 }, AT))).toBe("NOT_YOUR_ROLE");
    const collecting = apply(room, setup, 1, { statements: STATEMENTS, lie_index: 0 });
    expect(codeOf(() => twoTruths.submit(room, collecting, 1, { guess_index: 0 }, AT))).toBe("NOT_YOUR_ROLE");
    expect(codeOf(() => twoTruths.submit(room, collecting, 2, { guess_index: 5 }, AT))).toBe("INVALID_ANSWER");
  });

  it("gives the guesser the point for a correct guess and the owner the point otherwise", () => {
    const setup = makeRound({ phase: "setup", ownerSeat: 1 });
    const collecting = apply(room, setup, 1, { statements: STATEMENTS, lie_index: 2, story: "It was Dhoni!" });
    const lie = collecting.data.lieIndex as number;

    const right = apply(room, collecting, 2, { guess_index: lie });
    expect(twoTruths.isComplete(right)).toBe(true);
    const r1 = twoTruths.reveal(room, right);
    expect(r1.winnerSeat).toBe(2);
    expect(r1.line).toBe("Riya caught the lie in 1 second!"); // guessed at the same instant: singular
    expect(r1.starter).toMatch(/Ask Arjun/);

    const wrong = apply(room, collecting, 2, { guess_index: (lie + 1) % 3 });
    const r2 = twoTruths.reveal(room, wrong);
    expect(r2.winnerSeat).toBe(1);
    expect(r2.line).toBe("Arjun fooled Riya!");
  });
});

describe("Same Page", () => {
  it("deals five prompts and never repeats one already used in the room", () => {
    const used: string[] = [];
    for (let i = 0; i < 40; i++) {
      const dealt = dealPrompts(used, undefined);
      expect(dealt).toHaveLength(5);
      for (const p of dealt) expect(used).not.toContain(p.id);
      used.push(...dealt.map((p) => p.id));
    }
    expect(new Set(used).size).toBe(200);
  });

  it("respects the category and tops up from others when it runs low", () => {
    expect(dealPrompts([], "food").every((p) => p.tag === "food")).toBe(true);
    const almostAllFood = PROMPTS.filter((p) => p.tag === "food").slice(2).map((p) => p.id);
    const dealt = dealPrompts(almostAllFood, "food");
    expect(dealt).toHaveLength(5);
    expect(dealt.filter((p) => p.tag === "food")).toHaveLength(2);
  });

  it("runs out gracefully", () => {
    expect(codeOf(() => dealPrompts(PROMPTS.map((p) => p.id), undefined))).toBe("SERVER_ERROR");
  });

  function dealtRound() {
    const room = makeRoom();
    const start = samePage.start(room, 1, {});
    const round = makeRound({ game: "same_page", phase: start.phase, ownerSeat: null, data: start.data });
    const ids = (start.data.prompts as { id: string }[]).map((p) => p.id);
    return { room, round, ids };
  }

  it("accepts the five answers in any order and stores them in dealt order", () => {
    const { room, round, ids } = dealtRound();
    const answers = ids.map((id) => ({ prompt_id: id, mine: "a" as const, guess: "b" as const })).reverse();
    const out = samePage.submit(room, round, 1, { answers }, AT);
    expect((out.submission.answers as { prompt_id: string }[]).map((a) => a.prompt_id)).toEqual(ids);
  });

  it.each([
    ["four answers", (ids: string[]) => ids.slice(0, 4).map((id) => ({ prompt_id: id, mine: "a", guess: "a" }))],
    ["a duplicated prompt", (ids: string[]) => [...ids.slice(0, 4), ids[0]].map((id) => ({ prompt_id: id, mine: "a", guess: "a" }))],
    ["an unknown prompt", (ids: string[]) => [...ids.slice(0, 4), "food-999"].map((id) => ({ prompt_id: id, mine: "a", guess: "a" }))],
    ["a bad pick", (ids: string[]) => ids.map((id) => ({ prompt_id: id, mine: "c", guess: "a" }))],
  ])("rejects %s", (_label, build) => {
    const { room, round, ids } = dealtRound();
    expect(codeOf(() => samePage.submit(room, round, 1, { answers: build(ids) }, AT))).toBe("INVALID_ANSWER");
  });

  it("scores who guessed better and reports the match rate", () => {
    const { room, round, ids } = dealtRound();
    // Arjun picks a,a,a,a,a. Riya picks a,b,a,b,a. Arjun guesses Riya perfectly; Riya guesses all b.
    const riyaPicks = ["a", "b", "a", "b", "a"] as const;
    let r = apply(room, round, 1, { answers: ids.map((id, i) => ({ prompt_id: id, mine: "a", guess: riyaPicks[i] })) });
    expect(samePage.isComplete(r)).toBe(false);
    r = apply(room, r, 2, { answers: ids.map((id, i) => ({ prompt_id: id, mine: riyaPicks[i], guess: "b" })) });
    expect(samePage.isComplete(r)).toBe(true);
    const out = samePage.reveal(room, r);
    expect(out.winnerSeat).toBe(1);
    expect(out.line).toBe("Arjun read Riya's mind better: 5 of 5 right, vs 0.");
    expect(out.stat).toEqual({ kind: "match_rate", same: 3, total: 5 });
    expect(out.starter).toMatch(/Ask each other why/);
  });

  it("calls equal correct guesses a draw", () => {
    const { room, round, ids } = dealtRound();
    let r = apply(room, round, 1, { answers: ids.map((id) => ({ prompt_id: id, mine: "a", guess: "a" })) });
    r = apply(room, r, 2, { answers: ids.map((id) => ({ prompt_id: id, mine: "a", guess: "a" })) });
    const out = samePage.reveal(room, r);
    expect(out.winnerSeat).toBeNull();
    expect(out.line).toMatch(/Neck and neck/);
  });
});

describe("match rules", () => {
  it.each([
    [{ "1": 2, "2": 0 }, 2, 3, true],
    [{ "1": 1, "2": 1 }, 2, 3, false],
    [{ "1": 1, "2": 1 }, 3, 3, true],
    [{ "1": 0, "2": 0 }, 3, 3, true],
    [{ "1": 2, "2": 2 }, 4, 5, false],
    [{ "1": 3, "2": 1 }, 4, 5, true],
    [{ "1": 0, "2": 0 }, 0, 1, false],
    [{ "1": 1, "2": 0 }, 1, 1, true],
  ] as const)("score %j after %i rounds of %i: over = %s", (score, played, bestOf, over) => {
    expect(isMatchOver(score, played, bestOf)).toBe(over);
  });

  it("alternates games when none is chosen", () => {
    expect(nextGame(makeRoom())).toBe("two_truths");
    expect(nextGame(makeRoom({ round: makeRound({ game: "two_truths", phase: "revealed" }) }))).toBe("same_page");
    expect(nextGame(makeRoom({ round: makeRound({ game: "same_page", phase: "revealed" }) }))).toBe("two_truths");
  });
});
