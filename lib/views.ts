import { GAME_INFO, GAMES } from "./games/registry";
import { tokenTail } from "./ids";
import { partnerLabel } from "./names";
import { now } from "./time";
import type { RecapDoc, RoomDoc, Seat } from "./types";
import { otherSeat, seatKey } from "./types";

/**
 * Everything a seat may see goes through viewFor. It never includes token or PIN hashes,
 * the other seat's submission before the reveal, or any round secret for the other seat.
 */

export type NextAction =
  | "share_code"
  | "wait_for_partner"
  | "start_round"
  | "submit"
  | "wait"
  | "show_recap"
  | "new_game";

export interface RoundView {
  round_id: string;
  game: string;
  game_name: string;
  phase: string;
  /** "owner" / "guesser" for games with roles; "player" when both act the same way. */
  your_role: string;
  you_submitted?: boolean;
  partner_submitted?: boolean;
  deadline_at?: string;
  /** Game-specific, already redacted for this seat. */
  [key: string]: unknown;
}

export interface RecapView {
  result: "you_won" | "partner_won" | "tie";
  score: { you: number; partner: number };
  /** Omitted when the same lines are already in say_to_player. */
  lines?: string[];
  /** Omitted when the stake line is already in say_to_player. */
  stake?: string | null;
}

export interface SeatView {
  room_code: string;
  status: RoomDoc["status"];
  mode: RoomDoc["mode"];
  you: { seat: Seat; name: string; token_hint?: string };
  partner: { name: string; joined: boolean };
  score: { you: number; partner: number };
  best_of: number;
  rounds_played: number;
  round: RoundView | null;
  last_round?: { line: string; winner: "you" | "partner" | "draw" };
  recap?: RecapView;
  next_action: NextAction;
  say_to_player: string;
}

/** How a game describes the current round for one seat. Implemented per game in milestone 5. */
export interface RoundPresentation {
  view: RoundView;
  next_action: NextAction;
  say_to_player: string;
}

function presentRound(room: RoomDoc, seat: Seat): RoundPresentation | null {
  if (!room.round) return null;
  return GAMES[room.round.game]?.present(room, seat) ?? null;
}

export function recapFor(recap: RecapDoc, seat: Seat): RecapView {
  const mine = seatKey(seat);
  const theirs = seatKey(otherSeat(seat));
  return {
    result: recap.winner === seat ? "you_won" : recap.winner === "tie" || recap.winner === null ? "tie" : "partner_won",
    score: { you: recap.score[mine], partner: recap.score[theirs] },
    lines: recap.lines,
    stake: recap.stake,
  };
}

export function viewFor(room: RoomDoc, seat: Seat, opts: { token?: string } = {}): SeatView {
  const me = room.seats.find((s) => s.seat === seat);
  const partnerJoined = room.seats.length === 2;
  const partner = partnerLabel(room, seat);
  const mine = seatKey(seat);
  const theirs = seatKey(otherSeat(seat));

  const view: SeatView = {
    room_code: room.code,
    status: room.status,
    mode: room.mode,
    you: { seat, name: me?.nickname ?? `Player ${seat}` },
    partner: { name: partner, joined: partnerJoined },
    score: { you: room.match.score[mine], partner: room.match.score[theirs] },
    best_of: room.match.bestOf,
    rounds_played: room.history.length,
    round: null,
    next_action: "wait",
    say_to_player: "",
  };
  if (opts.token) view.you.token_hint = tokenTail(opts.token);

  const last = room.history[room.history.length - 1];
  if (last) {
    view.last_round = {
      line: last.line,
      winner: last.winnerSeat === null ? "draw" : last.winnerSeat === seat ? "you" : "partner",
    };
  }

  if (room.status === "ended") {
    // The recap lines go in say_to_player only, so they are not sent twice.
    if (room.recap) {
      // Lines and stake are in say_to_player; send them once.
      const { result, score } = recapFor(room.recap, seat);
      view.recap = { result, score };
    }
    delete view.last_round;
    view.next_action = "show_recap";
    const final = room.round?.phase === "revealed" ? presentRound(room, seat) : null;
    if (final) view.round = final.view;
    const finalLine = room.round?.result?.line;
    // Skip recap lines the final reveal already says: its own line, and a one-round match rate.
    const onlyOneSamePage = room.history.filter((h) => h.stat?.kind === "match_rate").length === 1;
    const lines = (room.recap?.lines ?? ["The game has ended."]).filter(
      (l) =>
        !final ||
        ((!finalLine || !l.includes(finalLine)) &&
          !(onlyOneSamePage && room.round?.game === "same_page" && l.startsWith("You picked the same answer"))),
    );
    view.say_to_player = [
      ...(final ? [final.say_to_player] : []),
      ...lines,
      "Every answer from this game is now deleted. Say \"start a Pairly game\" to play again.",
    ].join("\n");
    return view;
  }

  if (room.status === "waiting") {
    view.next_action = "share_code";
    view.say_to_player = `Send your partner this code: ${room.code}. They add Pairly to their own Claude or ChatGPT and say "Join Pairly game ${room.code}". The code works for 15 minutes.`;
    return view;
  }

  const round = room.round;
  const p = presentRound(room, seat);
  if (round && p && round.phase !== "revealed") {
    view.round = p.view;
    view.next_action = p.next_action;
    view.say_to_player = p.say_to_player;
    if (round.deadlineAt.getTime() < now().getTime() && p.next_action === "wait") {
      // A quiet partner never blocks the game: the stuck round can be replaced and counts as a draw.
      view.round.stuck = true;
      view.next_action = "start_round";
      view.say_to_player += ` This round has been waiting a while. Say "new round" to replace it; it will count as a draw.`;
    }
    return view;
  }

  const roundNo = room.history.length + 1;
  const games = Object.values(GAME_INFO)
    .map((g) => g.name)
    .join(" or ");
  let lead = `You're paired with ${partner}! `;
  if (round && p) {
    view.round = p.view;
    lead = `${p.say_to_player} `;
  } else if (view.last_round) {
    lead = `${view.last_round.line} `;
  }
  view.next_action = "start_round";
  view.say_to_player = `${lead}Ready for round ${roundNo} of ${room.match.bestOf}? Pick ${games}, or I'll choose.`;
  return view;
}

export { partnerLabel };
