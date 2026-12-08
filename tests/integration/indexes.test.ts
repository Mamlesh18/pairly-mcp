import { afterAll, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import { ensureIndexes } from "@/lib/indexes";

afterAll(async () => {
  await (await getDb()).dropDatabase();
  await closeDb();
});

describe("ensureIndexes", () => {
  it("creates the unique, lookup and TTL indexes", async () => {
    await ensureIndexes();
    const db = await getDb();
    const rooms = await db.collection("rooms").indexes();
    const limits = await db.collection("rate_limits").indexes();

    const byName = (list: typeof rooms, name: string) => list.find((i) => i.name === name);
    expect(byName(rooms, "code_unique")).toMatchObject({ key: { code: 1 }, unique: true });
    expect(byName(rooms, "seat_token")).toMatchObject({ key: { "seats.tokenHash": 1 } });
    expect(byName(rooms, "expire_ttl")).toMatchObject({ key: { expireAt: 1 }, expireAfterSeconds: 0 });
    expect(byName(limits, "key_unique")).toMatchObject({ key: { key: 1 }, unique: true });
    expect(byName(limits, "expire_ttl")).toMatchObject({ key: { expireAt: 1 }, expireAfterSeconds: 0 });
  });

  it("is safe to call repeatedly", async () => {
    await Promise.all([ensureIndexes(), ensureIndexes(), ensureIndexes()]);
  });

  it("rejects a duplicate room code", async () => {
    const rooms = (await getDb()).collection("rooms");
    await rooms.insertOne({ code: "DUPE22" });
    await expect(rooms.insertOne({ code: "DUPE22" })).rejects.toMatchObject({ code: 11000 });
  });
});
