// groq-stt.ts
// Reusable function: takes a .wav file and returns the text transcribed by Groq.
// It knows nothing about opencode: audio in, text out (Single Responsibility).

import { readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

function isMainModule(): boolean {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]!);
  } catch {
    return false;
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
try {
  const envPath = resolve(__dirname, ".env");
  const content = readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
} catch {
  // .env not found — rely on --env-file or system env
}

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions";
// The turbo model is faster, but it misunderstands accented speech much more often
const MODEL = "whisper-large-v3";

// The language is always set: when Whisper has to guess it, it sometimes translates
// what was said instead of transcribing it
export async function transcribe(
  audioPath: string,
  language = process.env.VOICE_LANGUAGE || "en"
): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not set in .env");
  }

  const fullPath = resolve(audioPath);
  const fileBuffer = await readFile(fullPath);

  const formData = new FormData();
  formData.append("file", new Blob([fileBuffer]), "audio.wav");
  formData.append("model", MODEL);
  formData.append("language", language);
  formData.append("response_format", "json");
  formData.append("temperature", "0");

  const response = await fetch(GROQ_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Groq API error ${response.status}: ${errorText}`
    );
  }

  const data = (await response.json()) as { text: string };
  return data.text;
}

// Can also be run directly: `tsx groq-stt.ts voice.wav`
if (isMainModule()) {
  const audioFile = process.argv[2];
  if (!audioFile) {
    console.error("Usage: tsx groq-stt.ts <path-to-audio.wav> [language]");
    process.exit(1);
  }
  transcribe(audioFile, process.argv[3])
    .then((text) => console.log(text))
    .catch((err) => {
      console.error("Error:", err.message);
      process.exit(1);
    });
}
