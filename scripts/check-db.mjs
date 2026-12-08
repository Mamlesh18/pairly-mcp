// Checks that the MongoDB in .env is reachable. Usage: npm run check:db
import { MongoClient } from "mongodb";
import { readFileSync } from "node:fs";
const env = Object.fromEntries(readFileSync(".env","utf8").split(/\r?\n/).filter(l=>l.includes("=")&&!l.startsWith("#")).map(l=>[l.slice(0,l.indexOf("=")).trim(), l.slice(l.indexOf("=")+1).trim().replace(/^["']|["']$/g,"")]));
const uri = env.MONGODB_URI ?? env.MONGODB_URL;
const c = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
try {
  await c.connect();
  const r = await c.db("admin").command({ ping: 1 });
  const cols = await c.db(env.MONGODB_DB || "pairly").listCollections().toArray();
  console.log("PING", r.ok, "| collections in", env.MONGODB_DB, ":", cols.map(x=>x.name));
} catch (e) { console.log("FAIL", e.name, e.message.replace(/mongodb(\+srv)?:\/\/[^@]+@/g,"mongodb://***@")); }
finally { await c.close(); }
