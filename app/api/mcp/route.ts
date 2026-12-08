import { createMcpHandler } from "mcp-handler";
import { registerTools, SERVER_INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from "@/lib/tools";

export const runtime = "nodejs";
export const maxDuration = 60;

const handler = createMcpHandler(registerTools, {
  serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
  instructions: SERVER_INSTRUCTIONS,
});

export { handler as GET, handler as POST, handler as DELETE };
