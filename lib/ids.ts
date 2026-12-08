import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/**
 * 30 characters, easy to read aloud: no 0/O, 1/I/L, and no U (avoids U/V mix-ups).
 */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;

export function generateRoomCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** "k7qf-2m " -> "K7QF2M". Strips everything except letters and digits. */
export function normalizeRoomCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** 32 random bytes, base64url (43 characters). */
export function generatePlayerToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 4-digit PIN, zero-padded. */
export function generateSeatPin(): string {
  return String(randomInt(10_000)).padStart(4, "0");
}

function hmac(value: string): string {
  return createHmac("sha256", config.tokenPepper).update(value, "utf8").digest("hex");
}

/** Stored and looked up by hash; the raw token never touches the database. */
export function hashToken(token: string): string {
  return hmac(`token:${token}`);
}

/** PINs are short, so the hash is bound to the room to stop cross-room lookups. */
export function hashPin(roomId: string, pin: string): string {
  return hmac(`pin:${roomId}:${pin}`);
}

/** Constant-time comparison of two hex digests. */
export function hashesEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

/** What the player may see of their token: the last 4 characters. */
export function tokenTail(token: string): string {
  return `…${token.slice(-4)}`;
}

/** Fisher–Yates shuffle using crypto.randomInt. Returns a new array. */
export function secureShuffle<T>(items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
