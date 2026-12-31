// test/recording.test.ts
// Tests voice.ts end to end without a microphone or a Groq key.
// A fake ffmpeg replaces the microphone with generated audio; everything else is real.
// Run: npm run test:audio (takes about a minute)

import { spawn, execFileSync } from "node:child_process";
import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(import.meta.url), "../..");
const TSX = import.meta.resolve("tsx");
const FFMPEG = execFileSync("which", ["ffmpeg"], { encoding: "utf-8" }).trim();
const TEMP = mkdtempSync(join(tmpdir(), "voice-test-"));

const STOPPED_BY_SILENCE = "Silence detected";
const NOTHING_SENT = "[voice-input:nothing-to-send]";
// Replaces groq-stt.ts: reports how many seconds of audio would be sent to Groq,
// or returns the transcript of the case
const FAKE_GROQ = `import { readFileSync } from "node:fs";
export async function transcribe(path: string, language?: string) {
  await new Promise((done) => setTimeout(done, Number(process.env.FAKE_DELAY_MS)));
  if (process.env.FAKE_TRANSCRIPT) return process.env.FAKE_TRANSCRIPT;
  const wav = readFileSync(path);
  return "SENT=" + wav.readUInt32LE(wav.indexOf("data") + 4) / 32000 + " LANGUAGE=" + language;
}`;

type Case = {
  name: string;
  sound: string; // ffmpeg expression: when the "voice" sounds (t = seconds)
  duration: number; // of the audio; always longer than "max"
  min: number; // the recording must last between "min" and "max" seconds
  max: number;
  messages: string[];
  sent?: number; // seconds of audio sent to Groq, without the silence
  language?: string; // argument of voice.ts
  maxRecordingMs?: number; // shortens the 5 minute limit to avoid waiting for it
  interruptAt?: number;
  transcript?: string; // what Groq answers
  isSent?: boolean; // the transcript must reach opencode
  groqDelayMs?: number;
};

// The simulated microphone starts about half a second ahead, so a phrase that ends
// at 2.3 s plus 4 s of silence takes about 5.8 s
const CASES: Case[] = [
  { name: "very short phrase", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: [STOPPED_BY_SILENCE, "LANGUAGE=es"], language: "es", sent: 1.8 },
  { name: "a 3 second pause does not stop it", sound: "lt(t,2)+between(t,5,7)", duration: 30, min: 10, max: 18, messages: [STOPPED_BY_SILENCE], sent: 6.5 },
  { name: "late start", sound: "between(t,8,10)", duration: 35, min: 13, max: 21, messages: [STOPPED_BY_SILENCE], sent: 3.5 },
  { name: "speaks for more than 60 seconds", sound: "lt(t,63)", duration: 90, min: 66, max: 76, messages: [STOPPED_BY_SILENCE], sent: 62.5 },
  { name: "clicks do not count as voice", sound: "lt(t,2)+lt(mod(t,3),0.004)", duration: 30, min: 5, max: 14, messages: [STOPPED_BY_SILENCE], sent: 1.5 },
  { name: "nobody speaks (only the microphone click)", sound: "between(t,0.3,0.7)", duration: 90, min: 59, max: 70, messages: ["No voice detected in 60 seconds", "nothing was transcribed"] },
  { name: "constant noise reaches the limit", sound: "1", duration: 45, min: 11, max: 22, messages: ["5 minute limit reached"], maxRecordingMs: 12_000 },
  { name: "interruption turns the microphone off", sound: "1", duration: 45, min: 4, max: 12, messages: [NOTHING_SENT, "cancelled"], interruptAt: 5 },
  { name: "cancelling during the transcription", sound: "between(t,1.5,2.3)", duration: 25, min: 8, max: 12, messages: [STOPPED_BY_SILENCE, NOTHING_SENT, "cancelled"], interruptAt: 9, groqDelayMs: 20_000 },
  { name: "an invented dot is not sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: [NOTHING_SENT, "No clear voice"], transcript: " ." },
  { name: "an invented phrase is not sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: [NOTHING_SENT, "No clear voice"], transcript: " Thank you." },
  { name: "an invented Spanish subtitle is not sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: [NOTHING_SENT, "No clear voice"], language: "es", transcript: " Subtítulos realizados por la comunidad de Amara.org" },
  { name: "an invented Spanish farewell is not sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: [NOTHING_SENT, "No clear voice"], language: "es", transcript: " ¡Gracias por ver!" },
  { name: "a real prompt about subtitles is sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: ["Añade subtítulos al video."], language: "es", transcript: "Añade subtítulos al video.", isSent: true },
  { name: "a real prompt with thanks is sent", sound: "between(t,1.5,2.3)", duration: 25, min: 5.5, max: 12, messages: ["Thank you, now fix the bug."], transcript: "Thank you, now fix the bug.", isSent: true },
];

function createFakeFfmpeg(): string {
  const folder = join(TEMP, "bin");
  mkdirSync(folder);
  const path = join(folder, "ffmpeg");
  writeFileSync(path, `#!/bin/bash
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = "-f" ] && [ "$2" = "avfoundation" ]; then args+=(-re); shift 2
  elif [ "$1" = "-i" ]; then args+=(-i "$SIMULATED_AUDIO"); shift 2
  else args+=("$1"); shift; fi
done
exec "${FFMPEG}" "\${args[@]}"
`);
  chmodSync(path, 0o755);
  return folder;
}

function isStillRecording(folder: string): boolean {
  try {
    execFileSync("pgrep", ["-f", join(folder, "tmp", "opencode-voice-audio-")]);
    return true;
  } catch {
    return false;
  }
}

async function runCase(testCase: Case, index: number, bin: string): Promise<string[]> {
  // Copy the program so it does not read the real .env or call Groq
  const folder = join(TEMP, String(index));
  mkdirSync(folder);
  writeFileSync(join(folder, "groq-stt.ts"), FAKE_GROQ);
  writeFileSync(join(folder, "package.json"), '{"type":"module"}');
  let code = readFileSync(join(REPO, "voice.ts"), "utf-8");
  if (testCase.maxRecordingMs) {
    const original = "MAX_RECORDING_MS = 300_000";
    if (!code.includes(original)) return [`"${original}" not found in voice.ts`];
    code = code.replace(original, `MAX_RECORDING_MS = ${testCase.maxRecordingMs}`);
  }
  writeFileSync(join(folder, "voice.ts"), code);

  const audio = join(folder, "simulated.wav");
  execFileSync(FFMPEG, ["-v", "error", "-f", "lavfi", "-i",
    `aevalsrc='0.2*sin(2764*t)*(${testCase.sound})':d=${testCase.duration}:s=16000`, "-ac", "1", audio]);

  // Its own temporary folder, to check that the audio is created there and deleted
  const tmp = join(folder, "tmp");
  mkdirSync(tmp);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SIMULATED_AUDIO: audio, TMPDIR: tmp,
    FAKE_TRANSCRIPT: testCase.transcript ?? "", FAKE_DELAY_MS: String(testCase.groqDelayMs ?? 0) };
  delete env.GROQ_API_KEY;
  delete env.OPENCODE_VOICE_STATUS;

  const start = Date.now();
  const child = spawn(process.execPath, ["--import", TSX, "voice.ts", ...(testCase.language ? [testCase.language] : [])], { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  let audioInTmp = false;
  let audioInProject = false;
  const findAudio = () => {
    if (readdirSync(tmp).some((name) => name.startsWith("opencode-voice-audio-"))) audioInTmp = true;
    if (readdirSync(folder).some((name) => name.endsWith(".wav") && name !== "simulated.wav")) audioInProject = true;
  };
  const finder = setInterval(findAudio, 500);
  child.stdout.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr.on("data", (d: Buffer) => (output += d.toString()));
  if (testCase.interruptAt) setTimeout(() => child.kill("SIGTERM"), testCase.interruptAt * 1000);
  await new Promise((done) => child.on("close", done));
  const seconds = (Date.now() - start) / 1000;
  clearInterval(finder);
  await new Promise((done) => setTimeout(done, 1000));

  const failures: string[] = [];
  if (seconds < testCase.min || seconds > testCase.max) {
    failures.push(`lasted ${seconds.toFixed(1)}s; expected between ${testCase.min} and ${testCase.max}`);
  }
  for (const message of testCase.messages) {
    if (!output.includes(message)) failures.push(`missing message "${message}". Output:\n${output}`);
  }
  if ((testCase.sent || testCase.isSent) && output.includes(NOTHING_SENT)) failures.push("the prompt was not sent");
  if (testCase.sent) {
    const sent = Number(output.match(/SENT=([\d.]+)/)?.[1]);
    if (!(Math.abs(sent - testCase.sent) <= 0.4)) failures.push(`sent ${sent}s of audio; expected about ${testCase.sent}`);
  }
  if (!audioInTmp) failures.push("the audio was not created in the temporary folder");
  if (audioInProject) failures.push("the audio was created in the project folder");
  if (readdirSync(tmp).some((name) => name.startsWith("opencode-voice-audio-"))) failures.push("the audio was not deleted");
  if (isStillRecording(folder)) failures.push("ffmpeg is still recording");
  console.log(`${failures.length ? "  ✗" : "  ✓"} ${testCase.name} (${seconds.toFixed(1)}s)`);
  return failures.map((f) => `${testCase.name}: ${f}`);
}

try {
  const bin = createFakeFfmpeg();
  const failures = (await Promise.all(CASES.map((testCase, i) => runCase(testCase, i, bin)))).flat();
  if (failures.length) {
    console.error(`\n${failures.join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log("\nAll tests passed.");
  }
} finally {
  rmSync(TEMP, { recursive: true, force: true });
}
