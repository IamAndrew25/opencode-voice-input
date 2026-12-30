// opencode-tui-plugin.ts
// opencode screen plugin: Esc cancels /voice.
// opencode ignores Esc while a command like /voice is running, so this plugin takes
// the key only during that time and stops voice.ts, which sends nothing.
// setup.sh installs it in ~/.config/opencode/tui-plugins/ and adds it to tui.json

import { mkdirSync, readFileSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Layer = {
  priority: number;
  commands: { name: string; title: string; hidden: boolean; run: () => void }[];
  bindings: { key: string; cmd: string }[];
};
type Api = {
  keymap: { registerLayer(layer: Layer): () => void };
  lifecycle: { onDispose(fn: () => void): unknown };
};

const CANCELLABLE = ["starting", "listening", "transcribing"];

const tui = async (api: Api) => {
  // Same folder as in opencode-plugin.ts
  const folder = join(tmpdir(), `opencode-voice-${process.pid}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });

  let pid = 0;
  let releaseEsc: (() => void) | undefined;
  const release = () => {
    releaseEsc?.();
    releaseEsc = undefined;
  };

  const cancel = () => {
    release();
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // It had already finished
    }
  };

  const watcher = watch(folder, () => {
    let status: { status: string; pid: number };
    try {
      status = JSON.parse(readFileSync(join(folder, "status"), "utf-8"));
    } catch {
      return; // does not exist yet, or is still being written
    }
    if (!CANCELLABLE.includes(status.status)) return release();
    pid = status.pid;
    releaseEsc ??= api.keymap.registerLayer({
      priority: 1000,
      commands: [{ name: "voice-input.cancel", title: "Cancel voice input", hidden: true, run: cancel }],
      bindings: [{ key: "escape", cmd: "voice-input.cancel" }],
    });
  });
  watcher.unref();

  api.lifecycle.onDispose(() => {
    watcher.close();
    release();
  });
};

export default { id: "opencode-voice-input", tui };
