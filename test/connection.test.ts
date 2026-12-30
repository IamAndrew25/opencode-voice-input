// test/connection.test.ts
// Checks what transcribe() does when Groq is slow or the connection fails.
// A local server replaces Groq, so it needs no API key or internet.
// Run: npm run test:connection

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transcribe } from "../groq-stt.ts";

const FIXTURE = resolve(fileURLToPath(import.meta.url), "../../voice.wav");
process.env.GROQ_API_KEY = "test_key"; // never use the real key here

// What the server does with each request
type Reply = "silent" | "half" | "disconnect" | "ok" | 401 | 500;
type Case = { name: string; replies: Reply[]; expected: string; timeoutMs: number };

// "replies" also sets how many requests are expected
const CASES: Case[] = [
  { name: "a normal answer", replies: ["ok"], expected: "hello", timeoutMs: 4_000 },
  { name: "Groq never answers", replies: ["silent"], expected: "did not respond in 0.5 seconds", timeoutMs: 500 },
  { name: "the answer stops halfway", replies: ["half"], expected: "did not respond in 0.5 seconds", timeoutMs: 500 },
  { name: "the connection fails once", replies: ["disconnect", "ok"], expected: "hello", timeoutMs: 4_000 },
  { name: "Groq's server fails once", replies: [500, "ok"], expected: "hello", timeoutMs: 4_000 },
  { name: "the connection fails twice", replies: ["disconnect", "disconnect"], expected: "Could not connect to Groq", timeoutMs: 4_000 },
  { name: "Groq's server fails twice", replies: [500, 500], expected: "Groq API error 500", timeoutMs: 4_000 },
  { name: "a wrong key is not retried", replies: [401], expected: "Groq API error 401", timeoutMs: 4_000 },
  { name: "both attempts share the time limit", replies: ["disconnect", "silent"], expected: "did not respond in 2 seconds", timeoutMs: 2_000 },
];

let replies: Reply[] = [];
let requests = 0;
const server = createServer((req, res) => {
  const reply = replies[requests++];
  req.resume();
  req.on("end", () => {
    if (reply === "silent") return;
    if (reply === "disconnect" || reply === undefined) return void req.socket.destroy();
    res.writeHead(typeof reply === "number" ? reply : 200, { "Content-Type": "application/json" });
    if (reply === "half") res.write('{"text":');
    else res.end('{"text":"hello"}');
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

// Send the requests to the local server instead of Groq
const realFetch = globalThis.fetch;
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
globalThis.fetch = (_input, init) => realFetch(url, init);

let failed = false;
for (const testCase of CASES) {
  replies = testCase.replies;
  requests = 0;
  // If the time limit does not work the request hangs, so the test has its own limit
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<string>((done) => {
    timer = setTimeout(() => done("STILL WAITING"), testCase.timeoutMs + 1_500);
  });
  const result = await Promise.race([
    transcribe(FIXTURE, "en", testCase.timeoutMs).catch((err: Error) => err.message),
    limit,
  ]);
  clearTimeout(timer);

  const ok = result.includes(testCase.expected) && requests === replies.length;
  if (!ok) failed = true;
  console.log(ok ? `  ✓ ${testCase.name}` : `  ✗ ${testCase.name}: got "${result}" after ${requests} requests`);
}
process.exit(failed ? 1 : 0);
