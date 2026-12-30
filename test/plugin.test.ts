// test/plugin.test.ts
// Checks the notices of the opencode plugin with a fake opencode client.
// Run: npm run test:plugin

import { writeFileSync } from "node:fs";
import { VoicePlugin } from "../opencode-plugin.ts";

const shown: string[] = [];
await VoicePlugin({
  client: { tui: { showToast: async ({ body }) => shown.push(body.variant) } },
});
const file = process.env.OPENCODE_VOICE_STATUS!;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
await wait(300); // the watcher needs a moment to start

let failed = false;
async function check(name: string, statuses: string[], expected: string[]) {
  shown.length = 0;
  for (const status of statuses) {
    writeFileSync(file, status);
    await wait(400);
  }
  const ok = shown.join() === expected.join();
  if (!ok) failed = true;
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}: expected [${expected}], got [${shown}]`);
}

await check(
  "a normal recording shows each notice once",
  ["listening", "transcribing", "done"],
  ["info", "info", "success"]
);
await check("every failure in a row is shown", Array(5).fill("error"), Array(5).fill("error"));
process.exit(failed ? 1 : 0);
