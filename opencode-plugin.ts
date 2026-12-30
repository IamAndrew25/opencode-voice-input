// opencode-plugin.ts
// opencode plugin: shows the status of /voice on screen and stops a prompt from
// being sent when there is nothing to send.
// opencode does not display a command's messages while it runs, so voice.ts writes
// its status to a file and this plugin shows it as a notice.
// setup.sh installs it in ~/.config/opencode/plugins/

import { mkdirSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Variant = "info" | "success" | "warning" | "error";
type Notice = { message: string; variant: Variant; duration: number };
type Client = { tui: { showToast(options: { body: Notice }): Promise<unknown> } };
type Part = { type: string; text?: string };

// Same mark as in voice.ts
const NOTHING_TO_SEND = "[voice-input:nothing-to-send]";

const NOTICES: Record<string, Notice> = {
  // Lasts as long as the longest recording; the next notice replaces it
  listening: { message: "🔴 Listening... speak now (Esc to cancel)", variant: "info", duration: 305_000 },
  // Lasts as long as the Groq time limit
  transcribing: { message: "⏳ Recording stopped. Transcribing...", variant: "info", duration: 65_000 },
  done: { message: "✅ Text sent", variant: "success", duration: 2_000 },
  cancelled: { message: "Voice input cancelled. Nothing was sent", variant: "warning", duration: 3_000 },
  error: { message: "❌ Voice input failed", variant: "error", duration: 8_000 },
};

export const VoicePlugin = async ({ client }: { client: Client }) => {
  // opencode-tui-plugin.ts runs in the same process and uses the same folder
  const folder = join(tmpdir(), `opencode-voice-${process.pid}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "status");
  // Commands started by opencode inherit this variable, and voice.ts reads it
  process.env.OPENCODE_VOICE_STATUS = file;

  // One write can trigger several events. The time tells a repeated event from
  // a new status with the same text, such as two errors in a row.
  let last = "";
  const watcher = watch(folder, () => {
    let text = "";
    let time = 0;
    let status: { status: string; message?: string };
    try {
      time = statSync(file).mtimeMs;
      text = readFileSync(file, "utf-8");
      status = JSON.parse(text);
    } catch {
      return; // does not exist yet, or is still being written
    }
    const current = `${text} ${time}`;
    if (current === last) return;
    last = current;
    const notice = NOTICES[status.status];
    if (!notice) return;
    const message = status.message ? `❌ ${status.message.slice(0, 300)}` : notice.message;
    client.tui.showToast({ body: { ...notice, message } }).catch(() => {});
  });
  watcher.unref();
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

  return {
    // An error here is the way to tell opencode not to send the prompt
    "command.execute.before": async (_input: unknown, output: { parts: Part[] }) => {
      if (output.parts.some((part) => part.text?.startsWith(NOTHING_TO_SEND))) {
        throw new Error("Voice input: nothing to send");
      }
    },
  };
};
