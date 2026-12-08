import { MongoMemoryReplSet } from "mongodb-memory-server";

let replSet: MongoMemoryReplSet | undefined;

/** One in-memory MongoDB for the whole test run. A replica set gives real atomic semantics. */
export async function setup({ provide }: { provide: (key: string, value: string) => void }) {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  provide("mongoUri", replSet.getUri());
}

export async function teardown() {
  await replSet?.stop();
}

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
