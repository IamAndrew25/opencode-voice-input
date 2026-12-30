// opencode-plugin.ts
// opencode plugin: shows the status of /voice on screen.
// opencode does not display a command's messages while it runs, so voice.ts writes
// its status to a file and this plugin shows it as a notice.
// setup.sh installs it in ~/.config/opencode/plugins/

import { mkdtempSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Variant = "info" | "success" | "warning" | "error";
type Notice = { message: string; variant: Variant; duration: number };
type Client = { tui: { showToast(options: { body: Notice }): Promise<unknown> } };

const NOTICES: Record<string, Notice> = {
  // Lasts as long as the longest recording; the next notice replaces it
  listening: { message: "🔴 Listening... speak now", variant: "info", duration: 305_000 },
  transcribing: { message: "⏳ Recording stopped. Transcribing...", variant: "info", duration: 10_000 },
  done: { message: "✅ Text sent", variant: "success", duration: 2_000 },
  error: { message: "❌ Voice input failed", variant: "error", duration: 5_000 },
};

export const VoicePlugin = async ({ client }: { client: Client }) => {
  const folder = mkdtempSync(join(tmpdir(), "opencode-voice-"));
  const file = join(folder, "status");
  // Commands started by opencode inherit this variable, and voice.ts reads it
  process.env.OPENCODE_VOICE_STATUS = file;

  // One write can trigger several events. The time tells a repeated event from
  // a new status with the same text, such as two errors in a row.
  let last = "";
  const watcher = watch(folder, () => {
    let status = "";
    let time = 0;
    try {
      time = statSync(file).mtimeMs;
      status = readFileSync(file, "utf-8");
    } catch {
      return; // does not exist yet
    }
    const current = `${status} ${time}`;
    if (current === last) return;
    last = current;
    const notice = NOTICES[status];
    if (notice) client.tui.showToast({ body: notice }).catch(() => {});
  });
  watcher.unref();
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

  return {};
};
