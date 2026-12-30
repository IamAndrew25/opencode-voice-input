# opencode-voice-input

Voice input for [opencode](https://opencode.ai): speak instead of typing. The project records audio from your microphone, transcribes it with Groq Whisper, and sends the text to OpenCode as your prompt.

- `/voice` for English and `/voice-es` for Spanish.
- It stops on its own after 4 seconds of silence.
- Press **Esc** to cancel: the microphone turns off and nothing is sent.
- On-screen notices show when it is listening, transcribing, or has failed.

> **Supported: Macs with Apple Silicon (M1 or later) and macOS 15 or later.** Recording uses the macOS audio system (`avfoundation`), so Windows and Linux are not supported yet. Older macOS versions and Intel Macs may work, but they are not officially supported.

## How It Works

```text
You speak -> ffmpeg records -> silence is detected -> Groq Whisper transcribes -> OpenCode receives the text as a prompt
```

| File | Responsibility |
|---|---|
| `voice.ts` | Records audio, detects silence, and calls transcription |
| `groq-stt.ts` | Sends a `.wav` file to the Groq API and returns its transcript |
| `opencode-plugin.ts` | Shows on-screen notices in OpenCode and stops empty or cancelled recordings from being sent |
| `opencode-tui-plugin.ts` | Cancels `/voice` when you press Esc |
| `setup.sh` | Installs the global `/voice` and `/voice-es` commands and the two plugins for OpenCode |

## Prerequisites

- **Mac with Apple Silicon** (M1 or later) and **macOS 15** or later
- **[Node.js](https://nodejs.org/)** v18 or later
- **[tsx](https://tsx.is)** v4 or later, to run TypeScript directly
- **[ffmpeg](https://ffmpeg.org/)**, to record from the microphone
- **[OpenCode](https://opencode.ai)**
- A free **[Groq API key](https://console.groq.com/keys)**

## Install

**1. Install the programs it needs.** With [Homebrew](https://brew.sh):

```bash
brew install node ffmpeg anomalyco/tap/opencode
npm install -g tsx
```

**2. Download the project.** Keep this folder: the commands run from it.

```bash
git clone https://github.com/IamAndrew25/opencode-voice-input.git
cd opencode-voice-input
```

**3. Add your Groq API key.** Create a free key at [console.groq.com/keys](https://console.groq.com/keys). Then create the `.env` file and open it:

```bash
cp .env.example .env
open -e .env
```

Replace `your_groq_api_key_here` with your key and save the file.

**4. Install the commands in OpenCode.**

```bash
./setup.sh
```

It checks that nothing is missing, and tells you what to install if something is. If you move the project folder later, run it again.

**5. Restart OpenCode** if it was already open.

## Use

1. Open OpenCode in any folder with `opencode`.
2. Type `/voice` (English) or `/voice-es` (Spanish) and press Enter.
3. Wait for the **Listening** notice, and speak.
4. Stay silent for 4 seconds. Your words are sent as the prompt.

Changed your mind? Press **Esc** while it is listening or transcribing. Nothing is sent.

### Allow the microphone

The first time you use `/voice`, macOS may ask whether your terminal app can use the microphone. Choose **Allow**.

If you did not see the question or chose not to allow it, open **System Settings → Privacy & Security → Microphone**, turn on your terminal app (Terminal, iTerm, VS Code...), and restart it.

## Update

Run these commands in the project folder, then restart OpenCode:

```bash
git pull
./setup.sh
```

## Uninstall

```bash
cd ~/.config/opencode
rm commands/voice.md commands/voice-es.md plugins/opencode-voice-input.ts tui-plugins/opencode-voice-input.ts
```

Then remove the line that ends in `tui-plugins/opencode-voice-input.ts` from `~/.config/opencode/tui.json`, restart OpenCode, and delete the project folder.

## Tips for Accurate Transcription

- Use the command for the language you are going to speak. Whisper uses one language per recording, so it may translate the rest if you mix them.
- Prefer the built-in microphone of your Mac. Bluetooth headsets can lower the audio quality and cause wrong words. You can change it in System Settings → Sound → Input.

## Troubleshooting

| Problem | What to do |
|---|---|
| `No voice detected` | [Allow the microphone](#allow-the-microphone) for your terminal app, and check the input selected in System Settings → Sound → Input |
| `No clear voice detected` | Whisper heard only noise, or a phrase it often invents from noise, such as "Thank you" said alone. Nothing was sent; try again |
| Esc does not cancel | Run `./setup.sh` again, follow its message about `tui.json` if there is one, and restart OpenCode |
| The text has wrong words | Use the built-in microphone instead of a Bluetooth headset |
| The text is translated | Use `/voice` for English and `/voice-es` for Spanish |
| `/voice` does not appear in OpenCode | Run `./setup.sh` again and restart OpenCode |
| `GROQ_API_KEY is not set in .env` | Add your key to `.env`, in the project folder |
| Error 429 from Groq | You reached the free limit. Wait a minute and try again |
| `Could not connect to Groq` or `Groq did not respond` | Check your internet connection and try again. A failed connection is already retried once |
| The recording does not stop | Loud constant noise counts as voice. Move to a quieter place; it always stops after 5 minutes |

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
| Groq time limit | `60s` | `TIMEOUT_MS` in `groq-stt.ts`: longest wait for the transcript, including one retry |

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

### Connection and notice tests

These tests need no microphone or API key, and GitHub Actions also runs them:

```bash
npm run test:connection  # slow or failed connections to Groq
npm run test:plugin      # notices, Esc and prompts that must not be sent
```

## Notes

- The `/voice` command executes `tsx voice.ts` and sends its standard output to OpenCode as the prompt.
- `.env` is ignored by Git, so your API key is not committed.
- The recording is saved in the macOS temporary folder, not in your project, and deleted when the command ends, even if transcription fails.
- Groq free-tier rate limits may require waiting briefly between requests.

## License

[MIT](LICENSE)
