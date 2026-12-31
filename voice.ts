// voice.ts
// Orchestrator: records audio from the microphone and transcribes it with Groq.
// Entry point for the /voice and /voice-es commands in opencode.
// Usage: tsx voice.ts [language], for example: tsx voice.ts es

import { transcribe } from "./groq-stt.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each recording has its own folder, outside the user's project: two recordings
// cannot overwrite each other, and the audio cannot end up in the user's Git
const TEMP_FOLDER = mkdtempSync(join(tmpdir(), "opencode-voice-audio-"));
const TEMP_AUDIO = join(TEMP_FOLDER, "voice.wav");
// Always delete the audio, even if something fails or the program is interrupted
process.on("exit", () => rmSync(TEMP_FOLDER, { recursive: true, force: true }));

type Status = "starting" | "listening" | "transcribing" | "done" | "cancelled" | "error";

// Reports the current status to the opencode plugins: one shows it on screen and
// the other uses "pid" to stop this program when the user presses Esc.
// Without the plugins (for example, in a terminal) it does nothing.
function notify(status: Status, message?: string) {
  const file = process.env.OPENCODE_VOICE_STATUS;
  if (!file) return;
  try {
    writeFileSync(file, JSON.stringify({ status, pid: process.pid, message }));
  } catch {
    // The notice is optional: it must never interrupt the recording
  }
}

// The plugin sees this mark and does not send the prompt. The rest of the text is
// only for opencode without the plugin, where the agent would act on its own.
const NOTHING_TO_SEND = "[voice-input:nothing-to-send]";
function sendNothing(reason: string) {
  process.stdout.write(
    `${NOTHING_TO_SEND} ${reason} ` +
    "Do not use tools or make changes. Only tell the user about this, in their language."
  );
}

// Esc in opencode or Ctrl+C in a terminal: turn off the microphone and send nothing
let ffmpeg: ChildProcess | undefined;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    ffmpeg?.kill("SIGINT");
    notify("cancelled");
    sendNothing("The user cancelled the voice input.");
    process.exit(130);
  });
}

// Whisper always writes something. Without clear speech it invents one of these
const INVENTED = new Set([
  "", "you", "thank you", "thank you very much", "thank you so much", "thanks for watching",
  "thank you for watching", "gracias", "muchas gracias", "gracias por ver el video",
  "gracias por ver", "gracias por ver el vídeo", "subtítulos realizados por la comunidad de amaraorg",
]);
function isInvented(text: string): boolean {
  return INVENTED.has(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().replace(/\s+/g, " "));
}

// ffmpeg measures the average level every 100 ms. The average is used instead of
// peaks so that a single noise (a key press, a knock) does not count as voice.
const VOICE_THRESHOLD_DB = -42;
const WINDOWS_PER_SECOND = 10;
const SILENCE_S = 4;
// Some microphones (especially Bluetooth ones) click when they turn on
const WARM_UP_S = 1;
const MEASURE_LEVEL = [
  "aresample=16000",
  "asetnsamples=1600",
  "astats=metadata=1:reset=1",
  "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=pipe\\\\:2:direct=1",
].join(",");

// First and last 100 ms windows with voice
type Speech = { first: number; last: number };

// Whisper invents phrases such as "Thank you" when it hears silence, so only the
// part with speech is kept, plus a margin so quiet syllables are not cut.
function trimToSpeech(path: string, { first, last }: Speech) {
  const BYTES_PER_WINDOW = 3200; // 100 ms at 16 kHz, 16 bits, mono
  const wav = readFileSync(path);
  const dataStart = wav.indexOf("data") + 8;
  const from = Math.max(WARM_UP_S * WINDOWS_PER_SECOND, first - 10);
  const to = last + 5;
  const audio = wav.subarray(dataStart + from * BYTES_PER_WINDOW, dataStart + to * BYTES_PER_WINDOW);

  const trimmed = Buffer.concat([wav.subarray(0, dataStart), audio]);
  trimmed.writeUInt32LE(trimmed.length - 8, 4);
  trimmed.writeUInt32LE(audio.length, dataStart - 4);
  writeFileSync(path, trimmed);
}

// Returns where the speech is, or null if no voice was detected
function recordAudio(): Promise<Speech | null> {
  return new Promise((resolve, reject) => {
    process.stderr.write(`🎙️  Recording... (speak; it stops after ${SILENCE_S} seconds of silence)\n`);

    const recorder = spawn(
      "ffmpeg",
      [
        "-y",
        "-f", "avfoundation",
        // The microphone selected in System Settings → Sound → Input
        "-i", ":default",
        "-ar", "16000",
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-af", MEASURE_LEVEL,
        // ffmpeg's own limit, in case this program is killed before it can stop it
        "-t", "305",
        TEMP_AUDIO,
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );
    ffmpeg = recorder;

    const MAX_WITHOUT_VOICE_MS = 60_000;
    const MAX_RECORDING_MS = 300_000;

    let windows = 0;
    let speech: Speech | null = null;
    let loudWindows = 0; // consecutive, above the threshold
    let silentWindows = 0; // since voice was last heard
    let stopped = false;

    const stop = (reason: string) => {
      if (stopped) return;
      stopped = true;
      process.stderr.write(reason);
      recorder.kill("SIGINT");
    };

    const noVoiceTimer = setTimeout(() => {
      if (!speech) stop("⏱️  No voice detected in 60 seconds, stopping the recording...\n");
    }, MAX_WITHOUT_VOICE_MS);

    const maxTimer = setTimeout(() => {
      stop("⏱️  5 minute limit reached, text may be missing at the end.\n");
    }, MAX_RECORDING_MS);

    let pending = "";
    recorder.stderr.on("data", (data: Buffer) => {
      // A message can arrive split: keep the last incomplete line
      const lines = (pending + data.toString()).split(/[\r\n]+/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const measurement = line.match(/RMS_level=(\S+)/);
        if (!measurement) continue;

        // Skip the warm-up, then tell the user they can speak
        windows++;
        if (windows <= WARM_UP_S * WINDOWS_PER_SECOND) continue;
        if (windows === WARM_UP_S * WINDOWS_PER_SECOND + 1) notify("listening");

        // Absolute silence arrives as "-inf": Number returns NaN, which is not above the threshold
        loudWindows = Number(measurement[1]) > VOICE_THRESHOLD_DB ? loudWindows + 1 : 0;
        silentWindows++;
        if (loudWindows >= 2) {
          speech = { first: speech?.first ?? windows - 2, last: windows };
          silentWindows = 0;
        }
        if (speech && silentWindows >= SILENCE_S * WINDOWS_PER_SECOND) {
          stop("🔇 Silence detected, stopping the recording...\n");
        }
      }
    });

    recorder.on("close", (code) => {
      clearTimeout(noVoiceTimer);
      clearTimeout(maxTimer);
      // ffmpeg exits with 255 or 0 when stopped with SIGINT
      if (code === 0 || code === 255 || code === null) {
        resolve(speech);
      } else {
        reject(new Error(`ffmpeg exited with code ${code}`));
      }
    });

    recorder.on("error", (err: Error) => {
      clearTimeout(noVoiceTimer);
      clearTimeout(maxTimer);
      reject(err);
    });
  });
}

async function main() {
  notify("starting");
  const speech = await recordAudio();

  if (!existsSync(TEMP_AUDIO)) {
    throw new Error("The audio file was not created. Does the terminal have microphone permission?");
  }
  if (!speech) {
    throw new Error("No voice detected, nothing was transcribed.");
  }

  trimToSpeech(TEMP_AUDIO, speech);
  notify("transcribing");
  process.stderr.write("⏳ Transcribing with Groq...\n");
  const text = await transcribe(TEMP_AUDIO, process.argv[2]);
  if (isInvented(text)) {
    throw new Error("No clear voice detected, nothing was sent.");
  }

  // Write the text to stdout so opencode can capture it
  notify("done");
  process.stdout.write(text);
}

main().catch((err) => {
  notify("error", err.message);
  process.stderr.write(`❌ Error: ${err.message}\n`);
  sendNothing(`Voice input failed: ${err.message}`);
  process.exit(1);
});
