import { config } from "./config";

/**
 * Privacy rule: never log tool arguments, answers, statements, nicknames or tokens.
 * Only the tool name, room id, outcome code and duration.
 */
export interface ToolLog {
  tool: string;
  roomId?: string;
  outcome: string;
  ms: number;
}

export function logTool(entry: ToolLog): void {
  if (config.logLevel === "silent") return;
  console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}

/** Logs an unexpected failure by type only, never the message, which could echo input. */
export function logServerError(tool: string, err: unknown): void {
  if (config.logLevel === "silent") return;
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(JSON.stringify({ at: new Date().toISOString(), tool, outcome: "SERVER_ERROR", kind }));
}
