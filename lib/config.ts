/** Reads server configuration from environment variables, lazily, so tests can set them first. */

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const config = {
  get mongoUri(): string {
    const uri = process.env.MONGODB_URI ?? process.env.MONGODB_URL;
    if (!uri) throw new Error("MONGODB_URI is not set");
    return uri;
  },
  get mongoDb(): string {
    return process.env.MONGODB_DB || "pairly";
  },
  get tokenPepper(): string {
    const pepper = process.env.TOKEN_PEPPER;
    if (!pepper || pepper.length < 32) {
      throw new Error("TOKEN_PEPPER must be set to at least 32 characters");
    }
    return pepper;
  },
  get roomIdleMinutes(): number {
    return intFromEnv("ROOM_IDLE_MINUTES", 30);
  },
  get roomMaxHours(): number {
    return intFromEnv("ROOM_MAX_HOURS", 24);
  },
  get logLevel(): string {
    return process.env.LOG_LEVEL || "info";
  },
};
