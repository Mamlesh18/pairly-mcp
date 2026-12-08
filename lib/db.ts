import { MongoClient, type Collection, type Db } from "mongodb";
import { attachDatabasePool } from "@vercel/functions";
import { config } from "./config";
import type { RateLimitDoc, RoomDoc } from "./types";

/**
 * One MongoClient per function instance, created lazily and reused across requests.
 * attachDatabasePool lets Vercel close idle connections before the function suspends.
 */
let client: MongoClient | null = null;
let clientPromise: Promise<MongoClient> | null = null;

function getClient(): Promise<MongoClient> {
  if (!clientPromise) {
    client = new MongoClient(config.mongoUri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8_000,
      appName: "pairly-mcp",
    });
    try {
      attachDatabasePool(client);
    } catch {
      // Not running on Vercel (local dev or tests): nothing to attach to.
    }
    clientPromise = client.connect().catch((err) => {
      clientPromise = null;
      client = null;
      throw err;
    });
  }
  return clientPromise;
}

export async function getDb(): Promise<Db> {
  return (await getClient()).db(config.mongoDb);
}

export async function roomsCollection(): Promise<Collection<RoomDoc>> {
  return (await getDb()).collection<RoomDoc>("rooms");
}

export async function rateLimitsCollection(): Promise<Collection<RateLimitDoc>> {
  return (await getDb()).collection<RateLimitDoc>("rate_limits");
}

/** For tests and scripts: close the shared client. */
export async function closeDb(): Promise<void> {
  const c = client;
  client = null;
  clientPromise = null;
  if (c) await c.close();
}
