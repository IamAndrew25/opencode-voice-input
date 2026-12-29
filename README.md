# opencode-voice-input

Voice input for [opencode](https://opencode.ai): speak instead of typing. The project records audio from your microphone, transcribes it with Groq Whisper, and sends the text to OpenCode as your prompt.

> **Supported: Macs with Apple Silicon (M1 or later) and macOS 15 or later.** Recording uses the macOS audio system (`avfoundation`), so Windows and Linux are not supported yet. Older macOS versions and Intel Macs may work, but they are not officially supported.

## How It Works

```text
You speak -> ffmpeg records -> silence is detected -> Groq Whisper transcribes -> OpenCode receives the text as a prompt
```

| File | Responsibility |
|---|---|
| `voice.ts` | Records audio, detects silence, and calls transcription |
| `groq-stt.ts` | Sends a `.wav` file to the Groq API and returns its transcript |
| `opencode-plugin.ts` | Shows on-screen notices in OpenCode while `/voice` is listening or transcribing |
| `setup.sh` | Installs the global `/voice` and `/voice-es` commands and the plugin for OpenCode |

## Prerequisites

- **Mac with Apple Silicon** (M1 or later) and **macOS 15** or later
- **[Node.js](https://nodejs.org/)** v18+ for native `fetch`
- **[tsx](https://tsx.is)** v4+ to run TypeScript directly
- **[ffmpeg](https://ffmpeg.org/)** for microphone capture and audio processing
- **[OpenCode](https://opencode.ai)** as the target TUI
- A free **[Groq API key](https://console.groq.com)**

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/IamAndrew25/opencode-voice-input.git
cd opencode-voice-input

# 2. Install local dependencies
npm install

# 3. Install tsx globally.
# setup.sh and the global /voice command require it to be available in PATH.
npm install -g tsx

# 4. Add your Groq API key
cp .env.example .env
# Edit .env and set GROQ_API_KEY

# 5. Install the /voice command globally in OpenCode
./setup.sh

# 6. Start OpenCode
opencode

# Type /voice (English) or /voice-es (Spanish), press Enter, and wait for the "Listening" notice.
# Speak, then stay silent for 4 seconds.
# Your speech becomes the prompt.
```

`setup.sh` checks for Node.js v18+, `tsx`, `ffmpeg`, OpenCode, and a valid `GROQ_API_KEY` before installing the command.

## Tips for Accurate Transcription

- Use the command for the language you are going to speak. Whisper uses one language per recording, so it may translate the rest if you mix them.
- Prefer the built-in microphone of your Mac. Bluetooth headsets can lower the audio quality and cause wrong words. You can change it in System Settings → Sound → Input.

## Configuration

Recording settings live in `voice.ts`, and the language of `/voice` can be changed in `.env`:

| Parameter | Default | Description |
|---|---:|---|
| Audio device | `:default` | Microphone selected in System Settings → Sound → Input |
| `/voice` language | `en` | To change it, add `VOICE_LANGUAGE=fr` (or another code) to `.env`. `/voice-es` always uses Spanish |
| Voice threshold | `-42dB` | Average level over 100 ms; anything below it counts as silence |
| Microphone warm-up | `1s` | Ignored at the start, because some microphones click when they turn on |
| Silence duration | `4s` | Silence required to stop recording |
| No-speech limit | `60s` | Recording stops if nobody has spoken by this time |
| Maximum recording | `5min` | Recording always stops at this limit |

To list audio devices on macOS:

```bash
ffmpeg -f avfoundation -list_devices true -i ""
```

> To always use a specific microphone, list the devices and replace `:default` in `voice.ts` with its number, for example `:1`. The numbers can change when devices are connected or disconnected.

## Verify Your Setup

Test transcription with an existing audio file:

```bash
tsx groq-stt.ts /path/to/audio.wav
```

Test the full microphone recording flow:

```bash
tsx voice.ts
```

## Run the Test Suite

`npm test` transcribes the included `voice.wav` fixture through Groq and validates the result. It requires a valid `GROQ_API_KEY` in `.env`.

```bash
npm test
```

The test verifies that:

- `groq-stt.ts` reaches the Groq API and parses its response.
- The committed `voice.wav` fixture produces a non-empty Spanish transcript.
- The transcript matches the expected output with `temperature=0`.

### Recording tests

`npm run test:audio` checks when the recording stops, using simulated audio. It needs `ffmpeg`, but no microphone or API key. GitHub Actions runs it on several macOS versions, together with the type check and the installer.

```bash
npm run test:audio
```

## Notes

- The `/voice` command executes `tsx voice.ts` and sends its standard output to OpenCode as the prompt.
- `.env` is ignored by Git, so your API key is not committed.
- `voice-temp.wav` is created in the current directory and always deleted, even if transcription fails.
- Groq free-tier rate limits may require waiting briefly between requests.

## License

[MIT](LICENSE)
