// test-groq-stt.ts
// Test script: checks that Groq transcribes correctly WITHOUT opencode.
// Usage: tsx test-groq-stt.ts voice.wav

import { transcribe } from "./groq-stt.ts";

async function main() {
  const audioFile = process.argv[2];

  if (!audioFile) {
    console.error("Usage: tsx test-groq-stt.ts <path-to-audio.wav> [language]");
    console.error("Example: tsx test-groq-stt.ts voice.wav es");
    process.exit(1);
  }

  console.log(`Transcribing: ${audioFile}...`);

  try {
    const text = await transcribe(audioFile, process.argv[3]);
    console.log("\n=== TRANSCRIPT ===");
    console.log(text);
    console.log("====================\n");
    console.log("✅ Groq works correctly.");
  } catch (err: any) {
    console.error("\n❌ Error:", err.message);
    console.error("\nPossible causes:");
    console.error("  - Wrong GROQ_API_KEY in .env");
    console.error("  - The audio file does not exist");
    console.error("  - Network problem");
    console.error("  - Free tier rate limit (wait 3s)");
    process.exit(1);
  }
}

main();
