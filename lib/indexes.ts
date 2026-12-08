import { getDb } from "./db";

let ensured: Promise<void> | null = null;

/** Creates every index once per cold start. createIndex is idempotent. */
export function ensureIndexes(): Promise<void> {
  if (!ensured) {
    ensured = createAll().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  return ensured;
}

async function createAll(): Promise<void> {
  const db = await getDb();
  const rooms = db.collection("rooms");
  const limits = db.collection("rate_limits");
  await Promise.all([
    rooms.createIndex({ code: 1 }, { unique: true, name: "code_unique" }),
    rooms.createIndex({ "seats.tokenHash": 1 }, { name: "seat_token" }),
    rooms.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0, name: "expire_ttl" }),
    limits.createIndex({ key: 1 }, { unique: true, name: "key_unique" }),
    limits.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0, name: "expire_ttl" }),
  ]);
}

/** For tests: forget that indexes were created (e.g. after dropping the database). */
export function resetIndexCache(): void {
  ensured = null;
}
