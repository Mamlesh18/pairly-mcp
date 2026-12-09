# pairly-mcp

A remote MCP server that lets two people, each in their own Claude or ChatGPT chat, play short games together: Two Truths and a Lie, and Same Page (would-you-rather). One player creates a game and gets a 6-character code; the partner joins with it. Answers stay hidden until both are in, and every record is deleted when the match ends. See `plan.md` for the full spec.

## Develop

```bash
cp .env.example .env   # fill in MONGODB_URI and TOKEN_PEPPER
npm install
npm run dev            # help page at http://localhost:3000, MCP endpoint at /api/mcp
```

## Test

```bash
npm test                         # unit + integration tests on an in-memory MongoDB
npm run test:e2e -- <mcp-url>    # full best-of-3 over HTTP with two clients (default http://localhost:3000/api/mcp)
npm run smoke -- <mcp-url>       # quick create / status / cancel check
npm run check:db                 # is the MongoDB in .env reachable?
SIM_SEED=42 SIM_MATCHES=200 npx vitest run tests/integration/simulation.test.ts   # longer random play
npx @modelcontextprotocol/inspector --cli <mcp-url> --transport http --method tools/list
```

## Deploy (Vercel + MongoDB Atlas)

1. Atlas: a cluster in AWS Mumbai (ap-south-1), a database user with readWrite on `pairly` only, and network access for Vercel (`0.0.0.0/0` with a strong password, or the Vercel Marketplace integration).
2. Import this repo into Vercel (Next.js is detected). `vercel.json` pins the region to `bom1`.
3. Environment variables: `MONGODB_URI`, `MONGODB_DB=pairly`, `TOKEN_PEPPER` (new 32 random bytes, hex: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), `ROOM_IDLE_MINUTES=30`, `ROOM_MAX_HOURS=24`, `LOG_LEVEL=info`.
4. Deploy, then run `npm run smoke -- https://<app>.vercel.app/api/mcp` and `npm run test:e2e -- https://<app>.vercel.app/api/mcp`.
5. Add `https://<app>.vercel.app/api/mcp` as a custom connector in Claude and in ChatGPT developer mode (the site's home page has the steps).
