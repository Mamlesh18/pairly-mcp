import type { RoomDoc, Seat } from "./types";
import { otherSeat } from "./types";

/**
 * How players are named. A leaf module (no game or view imports) so games can use it
 * without creating an import cycle with views.ts and the game registry.
 */

/** The name used for a seat in shared lines. If both chose the same nickname, add the seat number. */
export function displayName(room: Pick<RoomDoc, "seats">, seat: Seat): string {
  const me = room.seats.find((s) => s.seat === seat);
  const other = room.seats.find((s) => s.seat !== seat);
  const name = me?.nickname ?? `Player ${seat}`;
  if (other && other.nickname.toLowerCase() === name.toLowerCase()) return `${name} (player ${seat})`;
  return name;
}

/** How a seat's own view refers to the other player: their nickname, or "your partner" if the names match. */
export function partnerLabel(room: Pick<RoomDoc, "seats">, seat: Seat): string {
  const me = room.seats.find((s) => s.seat === seat);
  const other = room.seats.find((s) => s.seat === otherSeat(seat));
  if (!other) return "your partner";
  if (me && me.nickname.toLowerCase() === other.nickname.toLowerCase()) return "your partner";
  return other.nickname;
}
