import { describe, expect, it } from "vitest";
import { CATEGORIES, PROMPTS } from "@/lib/games/same-page";

describe("Same Page prompt bank", () => {
  it("has at least 200 prompts with unique ids", () => {
    expect(PROMPTS.length).toBeGreaterThanOrEqual(200);
    expect(new Set(PROMPTS.map((p) => p.id)).size).toBe(PROMPTS.length);
  });

  it("tags every prompt with a known category and has plenty in each", () => {
    for (const p of PROMPTS) expect(CATEGORIES).toContain(p.tag);
    for (const c of CATEGORIES) expect(PROMPTS.filter((p) => p.tag === c).length).toBeGreaterThanOrEqual(25);
  });

  it("has two different, short, readable options per prompt", () => {
    for (const p of PROMPTS) {
      expect(p.a.trim()).toBe(p.a);
      expect(p.b.trim()).toBe(p.b);
      expect(p.a.toLowerCase()).not.toBe(p.b.toLowerCase());
      expect(p.a.length).toBeGreaterThan(3);
      expect(p.a.length + p.b.length).toBeLessThanOrEqual(120);
      expect(`${p.a} ${p.b}`).not.toMatch(/would you rather/i);
      expect(`${p.a} ${p.b}`).not.toMatch(/\?$/);
    }
  });

  it("never repeats the same question", () => {
    const keys = PROMPTS.map((p) => `${p.a}|${p.b}`.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});
