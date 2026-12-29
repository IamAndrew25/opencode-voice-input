// voice.ts
// Orchestrator: records audio from the microphone and transcribes it with Groq.
// Single entry point for the /voice command in opencode.
// Usage: tsx voice.ts

import { transcribe } from "./groq-stt.ts";
import { spawn } from "node:child_process";
import { unlinkSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const TEMP_AUDIO = resolve("voice-temp.wav");

// Reports the current status to the opencode plugin, which shows it on screen.
// Without the plugin (for example, in a terminal) it does nothing.
function notify(status: "listening" | "transcribing" | "done" | "error") {
  const file = process.env.OPENCODE_VOICE_STATUS;
  if (!file) return;
  try {
    writeFileSync(file, status);
  } catch {
    // The notice is optional: it must never interrupt the recording
  }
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

// Returns true if voice was detected in the recording
function recordAudio(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    process.stderr.write(`🎙️  Recording... (speak; it stops after ${SILENCE_S} seconds of silence)\n`);

    const ffmpeg = spawn(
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

    const MAX_WITHOUT_VOICE_MS = 60_000;
    const MAX_RECORDING_MS = 300_000;

    let windows = 0;
    let voiceDetected = false;
    let loudWindows = 0; // consecutive, above the threshold
    let silentWindows = 0; // since voice was last heard
    let stopped = false;

    const stop = (reason: string) => {
      if (stopped) return;
      stopped = true;
      process.stderr.write(reason);
      ffmpeg.kill("SIGINT");
    };

    // If the program is interrupted, turn off the microphone and delete the audio
    const interrupt = () => {
      notify("error");
      ffmpeg.kill("SIGINT");
      if (existsSync(TEMP_AUDIO)) unlinkSync(TEMP_AUDIO);
      process.exit(130);
    };
    const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of SIGNALS) process.once(signal, interrupt);

    const noVoiceTimer = setTimeout(() => {
      if (!voiceDetected) stop("⏱️  No voice detected in 60 seconds, stopping the recording...\n");
    }, MAX_WITHOUT_VOICE_MS);

    const maxTimer = setTimeout(() => {
      stop("⏱️  5 minute limit reached, text may be missing at the end.\n");
    }, MAX_RECORDING_MS);

    let pending = "";
    ffmpeg.stderr.on("data", (data: Buffer) => {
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
          voiceDetected = true;
          silentWindows = 0;
        }
        if (voiceDetected && silentWindows >= SILENCE_S * WINDOWS_PER_SECOND) {
          stop("🔇 Silence detected, stopping the recording...\n");
        }
      }
    });

    ffmpeg.on("close", (code) => {
      clearTimeout(noVoiceTimer);
      clearTimeout(maxTimer);
      for (const signal of SIGNALS) process.off(signal, interrupt);
      // ffmpeg exits with 255 or 0 when stopped with SIGINT
      if (code === 0 || code === 255 || code === null) {
        resolve(voiceDetected);
      } else {
        reject(new Error(`ffmpeg exited with code ${code}`));
      }
    });

    ffmpeg.on("error", (err: Error) => {
      clearTimeout(noVoiceTimer);
      clearTimeout(maxTimer);
      reject(err);
    });
  });
}

async function main() {
  // Remove a leftover file from a previous run
  if (existsSync(TEMP_AUDIO)) {
    unlinkSync(TEMP_AUDIO);
  }

  let text: string;
  try {
    const voiceDetected = await recordAudio();

    if (!existsSync(TEMP_AUDIO)) {
      throw new Error("The audio file was not created. Does the terminal have microphone permission?");
    }
    // Whisper invents phrases when it receives silence, so silence is not sent
    if (!voiceDetected) {
      throw new Error("No voice detected, nothing was transcribed.");
    }

    notify("transcribing");
    process.stderr.write("⏳ Transcribing with Groq...\n");
    text = await transcribe(TEMP_AUDIO);
  } finally {
    // Always delete the audio, even if something fails
    if (existsSync(TEMP_AUDIO)) unlinkSync(TEMP_AUDIO);
  }

  // Write the text to stdout so opencode can capture it
  notify("done");
  process.stdout.write(text);
}

main().catch((err) => {
  notify("error");
  process.stderr.write(`❌ Error: ${err.message}\n`);
  // With an empty prompt, the opencode agent starts acting on its own
  process.stdout.write(
    `Voice input failed: ${err.message} ` +
    "Do not use tools or make changes. Only tell the user about this error, in their language."
  );
  process.exit(1);
});
