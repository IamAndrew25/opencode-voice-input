// test/plugin.test.ts
// Checks the two opencode plugins with a fake opencode.
// Run: npm run test:plugin

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { VoicePlugin } from "../opencode-plugin.ts";
import tuiPlugin from "../opencode-tui-plugin.ts";

let failed = false;
function check(name: string, got: unknown, expected: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failed = true;
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
}

const shown: { message: string; variant: string }[] = [];
const hooks = await VoicePlugin({
  client: { tui: { showToast: async ({ body }) => shown.push(body) } },
});
let pressEsc: (() => void) | undefined; // defined only while the plugin takes the key
await tuiPlugin.tui({
  keymap: {
    registerLayer(layer) {
      pressEsc = layer.commands[0]!.run;
      return () => (pressEsc = undefined);
    },
  },
  lifecycle: { onDispose() {} },
});

const file = process.env.OPENCODE_VOICE_STATUS!;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function report(status: string, extra: { pid?: number; message?: string } = {}) {
  writeFileSync(file, JSON.stringify({ status, pid: 0, ...extra }));
  await wait(400);
}
await wait(300); // the watchers need a moment to start

// Notices
for (const status of ["starting", "listening", "transcribing", "done"]) await report(status);
check("a normal recording shows each notice once", shown.map((n) => n.variant), ["info", "info", "success"]);
shown.length = 0;
for (let i = 0; i < 5; i++) await report("error", { message: "No voice" });
check("every failure in a row is shown, with its reason", shown.map((n) => n.message), Array(5).fill("❌ No voice"));

// Esc
const child = spawn("sleep", ["30"]);
const closed = new Promise((done) => child.on("close", (_code, signal) => done(signal)));
check("Esc is free before recording", pressEsc === undefined, true);
await report("listening", { pid: child.pid });
check("Esc is taken while listening", pressEsc !== undefined, true);
pressEsc?.();
check("Esc stops the recording", await Promise.race([closed, wait(2_000)]), "SIGTERM");
check("Esc is free after cancelling", pressEsc === undefined, true);
await report("transcribing");
check("Esc is taken while transcribing", pressEsc !== undefined, true);
await report("done");
check("Esc is free at the end", pressEsc === undefined, true);
child.kill();

// Prompts
const isSent = (text: string) =>
  hooks["command.execute.before"]({}, { parts: [{ type: "text", text }] }).then(() => true, () => false);
const mark = readFileSync(new URL("../voice.ts", import.meta.url), "utf-8").match(/NOTHING_TO_SEND = "(.+)"/)![1];
check("a prompt is sent", await isSent("Fix the bug"), true);
check("a cancelled recording is not sent", await isSent(`${mark} The user cancelled`), false);

process.exit(failed ? 1 : 0);
