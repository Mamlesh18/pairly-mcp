import { describe, expect, it } from "vitest";
import { samePage } from "@/lib/games/same-page";
import { twoTruths } from "@/lib/games/two-truths";
import type { RoomDoc, RoundDoc, Seat } from "@/lib/types";
import { viewFor } from "@/lib/views";
import { makeRoom, makeRound } from "../helpers/rooms";

/**
 * The core fair-play guarantee: before the reveal, a seat's view must not depend on the other
 * seat's secrets. We build pairs of rooms that differ ONLY in the partner's secret and require
 * byte-identical views. Hashes must never appear at all.
 */

const S = ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"];

function json(room: RoomDoc, seat: Seat) {
  return JSON.stringify(viewFor(room, seat));
}

function expectNoHashes(room: RoomDoc) {
  for (const seat of [1, 2] as const) {
    const out = json(room, seat);
    for (const s of room.seats) {
      expect(out).not.toContain(s.tokenHash);
      expect(out).not.toContain(s.pinHash);
    }
    expect(out).not.toMatch(/tokenHash|pinHash|submissions/);
  }
}

function withRound(round: RoundDoc): RoomDoc {
  return makeRoom({ round });
}

describe("Two Truths views", () => {
  const setupRound = (ownerSeat: Seat) => makeRound({ game: "two_truths", phase: "setup", ownerSeat });

  /** Collecting phase with a chosen lie position and story, same displayed order. */
  const collecting = (ownerSeat: Seat, lieIndex: number, story: string | null) =>
    makeRound({
      game: "two_truths",
      phase: "collecting",
      ownerSeat,
      data: { statements: S, lieIndex, story, collectingAt: new Date() },
      submissions: {
        [String(ownerSeat)]: { statements: S, lie_index: lieIndex, story },
        [String(ownerSeat === 1 ? 2 : 1)]: null,
      } as RoundDoc["submissions"],
    });

  for (const owner of [1, 2] as const) {
    const guesser: Seat = owner === 1 ? 2 : 1;

    it(`setup (owner seat ${owner}): views carry no hashes and roles are right`, () => {
      const room = withRound(setupRound(owner));
      expectNoHashes(room);
      expect(viewFor(room, owner)).toMatchObject({ next_action: "submit", round: { your_role: "owner" } });
      expect(viewFor(room, guesser)).toMatchObject({ next_action: "wait", round: { your_role: "guesser" } });
    });

    it(`collecting (owner seat ${owner}): the guesser's view does not depend on the lie or the story`, () => {
      const a = withRound(collecting(owner, 0, "It was in 2019"));
      const b = withRound(collecting(owner, 2, "Totally different secret story"));
      const c = withRound(collecting(owner, 1, null));
      expect(json(a, guesser)).toBe(json(b, guesser));
      expect(json(a, guesser)).toBe(json(c, guesser));
      expect(json(a, guesser)).not.toMatch(/lie_?index|is_lie|story|It was in 2019/i);
      expectNoHashes(a);

      const v = viewFor(a, guesser);
      expect(v.next_action).toBe("submit");
      expect((v.round!.statements as { partner_text: string }[]).map((s) => s.partner_text)).toEqual(S);
    });

    it(`collecting (owner seat ${owner}): the owner sees their own lie, nothing of the partner`, () => {
      const room = withRound(collecting(owner, 2, "story"));
      const v = viewFor(room, owner);
      expect(v.next_action).toBe("wait");
      expect((v.round!.your_statements as { is_lie: boolean }[])[2].is_lie).toBe(true);
    });

    it(`revealed (owner seat ${owner}): both see the lie and the story`, () => {
      const round = collecting(owner, 1, "The pool story");
      const done: RoundDoc = {
        ...round,
        submissions: { ...round.submissions, [String(guesser)]: { guess_index: 0 } } as RoundDoc["submissions"],
      };
      const result = twoTruths.reveal(makeRoom({ round: done }), done);
      const room = withRound({ ...done, phase: "revealed", result: { winnerSeat: result.winnerSeat, line: result.line, reveal: result.reveal } });
      expectNoHashes(room);
      for (const seat of [1, 2] as const) {
        const out = json(room, seat);
        expect(out).toContain("The pool story");
        expect(out).toContain('"is_lie":true');
        expect(viewFor(room, seat).next_action).toBe("start_round");
      }
    });
  }
});

describe("Same Page views", () => {
  const room0 = makeRoom();
  const start = samePage.start(room0, 1, {});
  const ids = (start.data.prompts as { id: string }[]).map((p) => p.id);
  const answers = (mine: string[], guess: string[]) => ({
    answers: ids.map((id, i) => ({ prompt_id: id, mine: mine[i], guess: guess[i] })),
  });
  const X = answers(["a", "a", "a", "a", "a"], ["b", "b", "b", "b", "b"]);
  const Y = answers(["b", "a", "b", "a", "b"], ["a", "a", "b", "b", "a"]);

  const round = (s1: unknown, s2: unknown) =>
    makeRound({
      game: "same_page",
      phase: "collecting",
      ownerSeat: null,
      data: start.data,
      submissions: { "1": s1, "2": s2 } as RoundDoc["submissions"],
    });

  it("before either answers, both see the same five prompts", () => {
    const room = withRound(round(null, null));
    expectNoHashes(room);
    expect(viewFor(room, 1).round!.prompts).toEqual(viewFor(room, 2).round!.prompts);
    expect(viewFor(room, 1).next_action).toBe("submit");
  });

  for (const seat of [1, 2] as const) {
    const other = seat === 1 ? 2 : 1;
    const place = (mine: unknown, theirs: unknown) => (seat === 1 ? round(mine, theirs) : round(theirs, mine));

    it(`seat ${seat}, partner answered: my view does not depend on the partner's answers`, () => {
      for (const mine of [null, X]) {
        const a = withRound(place(mine, X));
        const b = withRound(place(mine, Y));
        expect(json(a, seat)).toBe(json(b, seat));
        expectNoHashes(a);
        expect(viewFor(a, seat).round!.partner_submitted).toBe(true);
      }
    });

    it(`seat ${seat}, I answered first: I see only my own answers and wait`, () => {
      const room = withRound(place(Y, null));
      const v = viewFor(room, seat);
      expect(v.next_action).toBe("wait");
      expect(v.round!.your_answers).toHaveLength(5);
      expect(v.round).not.toHaveProperty("results");
      expect(viewFor(room, other).next_action).toBe("submit");
    });
  }

  it("after the reveal, both see both picks", () => {
    const done = round(X, Y);
    const out = samePage.reveal(makeRoom({ round: done }), done);
    const room = withRound({ ...done, phase: "revealed", result: { winnerSeat: out.winnerSeat, line: out.line, reveal: out.reveal } });
    expectNoHashes(room);
    const v1 = viewFor(room, 1).round!.results as { you: string; partner: string }[];
    const v2 = viewFor(room, 2).round!.results as { you: string; partner: string }[];
    expect(v1.map((r) => r.you)).toEqual(v2.map((r) => r.partner));
    expect(v1.map((r) => r.you)).toEqual(["a", "a", "a", "a", "a"]);
  });
});

describe("generic views", () => {
  it("calls the partner 'your partner' when both picked the same nickname", () => {
    const room = makeRoom();
    room.seats[1].nickname = "arjun";
    expect(viewFor(room, 1).partner.name).toBe("your partner");
  });

  it("offers to replace a stuck round to the waiting player", () => {
    const room = makeRoom({ round: makeRound({ phase: "setup", ownerSeat: 1, deadlineAt: new Date("2000-01-01") }) });
    const waiting = viewFor(room, 2);
    expect(waiting.next_action).toBe("start_round");
    expect(waiting.round!.stuck).toBe(true);
    expect(viewFor(room, 1).next_action).toBe("submit");
  });
});

describe("reveal wording", () => {
  const S2 = ["I have been to Ladakh twice", "I cannot swim at all", "I once met a famous cricketer"];
  function revealed(correct: boolean): RoomDoc {
    const t0 = new Date("2026-12-08T10:00:00Z");
    const round = makeRound({
      game: "two_truths",
      phase: "collecting",
      ownerSeat: 1,
      data: { statements: S2, lieIndex: 2, story: null, collectingAt: t0, guessedAt: new Date(t0.getTime() + 12_000) },
      submissions: { "1": { statements: S2, lie_index: 2, story: null }, "2": { guess_index: correct ? 2 : 0 } },
    });
    const out = twoTruths.reveal(makeRoom({ round }), round);
    return makeRoom({ round: { ...round, phase: "revealed", result: { winnerSeat: out.winnerSeat, line: out.line, reveal: out.reveal } } });
  }

  it("speaks to each player as 'you' and names the partner", () => {
    const caught = revealed(true);
    expect(viewFor(caught, 2).say_to_player).toMatch(/^Statement 3 was the lie\. You caught the lie in 12 seconds! Point to you\./);
    expect(viewFor(caught, 1).say_to_player).toMatch(/^Statement 3 was the lie\. Riya caught your lie in 12 seconds! Point to Riya\./);
    const fooled = revealed(false);
    expect(viewFor(fooled, 2).say_to_player).toMatch(/so Arjun fooled you! Point to Arjun\./);
    expect(viewFor(fooled, 1).say_to_player).toMatch(/Riya picked statement 1, so you fooled them! Point to you\./);
  });
});
