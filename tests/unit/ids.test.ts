import { describe, expect, it } from "vitest";
import {
  CODE_ALPHABET,
  generatePlayerToken,
  generateRoomCode,
  generateSeatPin,
  hashPin,
  hashToken,
  hashesEqual,
  normalizeRoomCode,
  secureShuffle,
  tokenTail,
} from "@/lib/ids";

describe("room codes", () => {
  it("uses a 30-character alphabet with no 0, O, 1, I or L", () => {
    expect(CODE_ALPHABET).toHaveLength(30);
    expect(new Set(CODE_ALPHABET).size).toBe(30);
    for (const bad of ["0", "O", "1", "I", "L"]) expect(CODE_ALPHABET).not.toContain(bad);
  });

  it("generates 6 characters from the alphabet", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateRoomCode();
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    }
  });

  it.each([
    ["k7qf2m", "K7QF2M"],
    ["K7Q F2M", "K7QF2M"],
    ["k7q-f2m", "K7QF2M"],
    ["  k7qf2m\n", "K7QF2M"],
    ["#K7.QF_2M!", "K7QF2M"],
  ])("normalises %j to %s", (input, expected) => {
    expect(normalizeRoomCode(input)).toBe(expected);
  });
});

describe("tokens and PINs", () => {
  it("generates 32-byte base64url tokens that differ", () => {
    const a = generatePlayerToken();
    const b = generatePlayerToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
  });

  it("generates 4-digit PINs", () => {
    for (let i = 0; i < 200; i++) expect(generateSeatPin()).toMatch(/^\d{4}$/);
  });

  it("hashes tokens deterministically with HMAC-SHA256 and never returns the token", () => {
    const t = generatePlayerToken();
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).toBe(h);
    expect(h).not.toContain(t);
    expect(hashToken(generatePlayerToken())).not.toBe(h);
  });

  it("depends on the pepper", () => {
    const t = generatePlayerToken();
    const before = hashToken(t);
    const saved = process.env.TOKEN_PEPPER;
    process.env.TOKEN_PEPPER = "another-pepper-0123456789abcdef0123456789";
    try {
      expect(hashToken(t)).not.toBe(before);
    } finally {
      process.env.TOKEN_PEPPER = saved;
    }
  });

  it("binds PIN hashes to the room", () => {
    expect(hashPin("roomA", "1234")).not.toBe(hashPin("roomB", "1234"));
    expect(hashPin("roomA", "1234")).toBe(hashPin("roomA", "1234"));
  });

  it("compares hashes in constant time and rejects mismatches", () => {
    const h = hashToken("x");
    expect(hashesEqual(h, hashToken("x"))).toBe(true);
    expect(hashesEqual(h, hashToken("y"))).toBe(false);
    expect(hashesEqual(h, "")).toBe(false);
    expect(hashesEqual(h, "abcd")).toBe(false);
  });

  it("shows only the last 4 characters of a token", () => {
    const t = generatePlayerToken();
    expect(tokenTail(t)).toBe(`…${t.slice(-4)}`);
  });
});

describe("secureShuffle", () => {
  it("returns a permutation without mutating the input", () => {
    const input = [1, 2, 3, 4, 5];
    const out = secureShuffle(input);
    expect(input).toEqual([1, 2, 3, 4, 5]);
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("puts every item in every position over many runs", () => {
    const seen = [new Set<number>(), new Set<number>(), new Set<number>()];
    for (let i = 0; i < 300; i++) secureShuffle([0, 1, 2]).forEach((v, pos) => seen[pos].add(v));
    for (const s of seen) expect(s.size).toBe(3);
  });
});
