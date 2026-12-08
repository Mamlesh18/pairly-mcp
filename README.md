# pairly-mcp

A remote MCP server that lets two people, each in their own Claude or ChatGPT chat, play short games together. See `plan.md` for the full spec.

## Develop

```bash
cp .env.example .env   # fill in MONGODB_URI and TOKEN_PEPPER
npm install
npm run dev            # MCP endpoint at http://localhost:3000/api/mcp
npm test               # unit + integration tests (in-memory MongoDB)
```
