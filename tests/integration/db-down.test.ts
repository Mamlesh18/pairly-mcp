import { describe, expect, it, vi } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Point this file's server at a port where nothing listens, before the first database call.
process.env.MONGODB_URI = "mongodb://127.0.0.1:1/?directConnection=true";

describe("MongoDB unreachable", () => {
  it("answers with a friendly isError result and logs no input", async () => {
    const { POST, GET, DELETE } = await import("@/app/api/mcp/route");
    const transport = new StreamableHTTPClientTransport(new URL("http://pairly.test/api/mcp"), {
      fetch: async (url, init) => {
        const req = new Request(url, init);
        return (req.method === "GET" ? GET : req.method === "DELETE" ? DELETE : POST)(req);
      },
    });
    const client = new Client({ name: "db-down", version: "1.0.0" });
    await client.connect(transport);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      // list_games needs no database and still works.
      const games = (await client.callTool({ name: "list_games", arguments: {} })) as { isError?: boolean };
      expect(games.isError).toBeFalsy();

      const res = (await client.callTool({ name: "create_room", arguments: { nickname: "SecretNick" } })) as {
        isError?: boolean;
        content: { text: string }[];
        structuredContent: { error: { code: string } };
      };
      expect(res.isError).toBe(true);
      expect(res.structuredContent.error.code).toBe("SERVER_ERROR");
      expect(res.content[0].text).toMatch(/having trouble, try again in a minute/);
      const logged = [...errors.mock.calls, ...logs.mock.calls].map((c) => c.join(" ")).join("\n");
      expect(logged).toContain("SERVER_ERROR");
      expect(logged).not.toContain("SecretNick");
      expect(logged).not.toContain("127.0.0.1");
    } finally {
      errors.mockRestore();
      logs.mockRestore();
      await client.close();
    }
  }, 30_000);
});
