import type { RecapDoc, RoomDoc, Seat } from "./types";
import { otherSeat, seatKey } from "./types";

/** The name used for a seat. If both players chose the same nickname, add the seat number. */
export function displayName(room: Pick<RoomDoc, "seats">, seat: Seat): string {
  const me = room.seats.find((s) => s.seat === seat);
  const other = room.seats.find((s) => s.seat !== seat);
  const name = me?.nickname ?? `Player ${seat}`;
  if (other && other.nickname.toLowerCase() === name.toLowerCase()) return `${name} (player ${seat})`;
  return name;
}

export function decideWinner(score: RoomDoc["match"]["score"]): Seat | "tie" {
  if (score["1"] > score["2"]) return 1;
  if (score["2"] > score["1"]) return 2;
  return "tie";
}

/** Builds the end-of-match recap from the room's history. Kept short: it must fit in a chat reply. */
export function buildRecap(
  room: RoomDoc,
  reason: RecapDoc["reason"],
  endedBySeat: Seat | null,
): RecapDoc {
  const score = { ...room.match.score };
  const winner = decideWinner(score);
  const lines: string[] = [];
  const rounds = room.history.length;

  if (rounds === 0) {
    lines.push(
      endedBySeat
        ? `${displayName(room, endedBySeat)} ended the game before any rounds were played.`
        : "The game ended before any rounds were played.",
    );
  } else {
    const prefix = reason === "finished" ? "" : "Game ended early. ";
    if (winner === "tie") {
      lines.push(`${prefix}It's a tie, ${score["1"]}–${score["2"]}.`);
    } else {
      const w = score[seatKey(winner)];
      const l = score[seatKey(otherSeat(winner))];
      lines.push(`${prefix}${displayName(room, winner)} wins ${w}–${l}!`);
    }

    const best = [...room.history].reverse().find((h) => h.winnerSeat !== null) ?? room.history[0];
    if (best) lines.push(`Best moment: ${best.line}`);

    let same = 0;
    let total = 0;
    for (const h of room.history) {
      if (h.stat?.kind === "match_rate") {
        same += h.stat.same;
        total += h.stat.total;
      }
    }
    if (total > 0) lines.push(`You picked the same answer on ${same} of ${total} would-you-rathers.`);

    const starter = [...room.history].reverse().find((h) => h.starter)?.starter;
    if (starter) lines.push(`Talk about it: ${starter}`);
  }

  if (room.stake) {
    if (winner === "tie" || rounds === 0) {
      lines.push(`Stake: "${room.stake}". It's a tie, so you share it.`);
    } else {
      lines.push(`Stake: "${room.stake}". That one's on ${displayName(room, otherSeat(winner))}.`);
    }
  }

  return { score, winner: rounds === 0 ? "tie" : winner, reason, endedBySeat, lines, stake: room.stake };
}
