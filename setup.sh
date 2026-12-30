#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
COMMANDS_DIR="$HOME/.config/opencode/commands"

echo "Installing the /voice and /voice-es commands for opencode..."
echo "Repo path: $REPO_DIR"
echo ""

# --- Preflight: check dependencies before failing at runtime ---
MISSING=0

check_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "  ✗ Missing: $1"
    MISSING=1
  fi
}

check_node_version() {
  if command -v node >/dev/null 2>&1; then
    NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
    if [ "$NODE_MAJOR" -lt 18 ]; then
      echo "  ✗ Node.js v18+ required (found v$(node --version))"
      MISSING=1
    fi
  fi
}

echo "Checking prerequisites..."
check_cmd node
check_node_version
check_cmd tsx
check_cmd ffmpeg
check_cmd opencode

if [ ! -f "$REPO_DIR/.env" ]; then
  echo "  ✗ Missing: .env file (copy .env.example to .env and set GROQ_API_KEY)"
  MISSING=1
elif ! grep -q "^GROQ_API_KEY=" "$REPO_DIR/.env" 2>/dev/null; then
  echo "  ✗ Missing: GROQ_API_KEY not set in .env"
  MISSING=1
else
  # Make sure it is not the placeholder value from the example
  KEY_VALUE=$(grep "^GROQ_API_KEY=" "$REPO_DIR/.env" | cut -d= -f2-)
  if [ "$KEY_VALUE" = "your_groq_api_key_here" ] || [ -z "$KEY_VALUE" ]; then
    echo "  ✗ GROQ_API_KEY in .env is still the placeholder — set your real key"
    MISSING=1
  fi
fi

if [ "$MISSING" -ne 0 ]; then
  echo ""
  echo "Prerequisites check failed. Fix the missing items above and re-run ./setup.sh"
  echo ""
  echo "  Install:"
  echo "    node:  https://nodejs.org/  (or: brew install node)"
  echo "    tsx:   npm install -g tsx   (or run: npm install)"
  echo "    ffmpeg: brew install ffmpeg"
  echo "    opencode: https://opencode.ai"
  echo "    .env:  cp .env.example .env  && edit GROQ_API_KEY"
  exit 1
fi

echo "  ✓ All prerequisites present"
echo ""

# --- Install local dependencies ---
if [ -f "$REPO_DIR/package.json" ]; then
  echo "Installing npm dependencies..."
  (cd "$REPO_DIR" && npm install --silent)
  echo ""
fi

# --- Install the global /voice and /voice-es commands ---
mkdir -p "$COMMANDS_DIR"

cat > "$COMMANDS_DIR/voice.md" << EOF
---
description: Record your voice in English and send it as a prompt
agent: build
---

!\`tsx "$REPO_DIR/voice.ts"\`
EOF

cat > "$COMMANDS_DIR/voice-es.md" << EOF
---
description: Record your voice in Spanish and send it as a prompt
agent: build
---

!\`tsx "$REPO_DIR/voice.ts" es\`
EOF

# --- Remove the /voz command installed by versions before 1.2.0 ---
OLD_COMMAND="$COMMANDS_DIR/voz.md"
if grep -qE '^!`tsx .*/voz\.ts"?`$' "$OLD_COMMAND" 2>/dev/null; then
  rm "$OLD_COMMAND"
  echo "Removed the old /voz command. Use /voice instead."
fi

# --- Install the plugin that shows the on-screen notices ---
PLUGINS_DIR="$HOME/.config/opencode/plugins"
mkdir -p "$PLUGINS_DIR"
cp "$REPO_DIR/opencode-plugin.ts" "$PLUGINS_DIR/opencode-voice-input.ts"

# --- Install the screen plugin that cancels with Esc ---
# opencode only loads screen plugins listed in tui.json; other settings are kept
TUI_PLUGIN="$HOME/.config/opencode/tui-plugins/opencode-voice-input.ts"
TUI_CONFIG="$HOME/.config/opencode/tui.json"
mkdir -p "$(dirname "$TUI_PLUGIN")"
cp "$REPO_DIR/opencode-tui-plugin.ts" "$TUI_PLUGIN"
if ! node - "$TUI_CONFIG" "$TUI_PLUGIN" << 'EOF'
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const [config, plugin] = process.argv.slice(2);
try {
  const settings = existsSync(config)
    ? JSON.parse(readFileSync(config, "utf-8"))
    : { $schema: "https://opencode.ai/tui.json" };
  settings.plugin ??= [];
  if (!settings.plugin.includes(plugin)) {
    settings.plugin.push(plugin);
    writeFileSync(config, JSON.stringify(settings, null, 2) + "\n");
  }
} catch {
  process.exit(1); // for example, the file has comments
}
EOF
then
  echo "  ! Could not edit $TUI_CONFIG. To cancel with Esc, add this line to its \"plugin\" list:"
  echo "    \"$TUI_PLUGIN\""
fi

echo "Done. /voice (English) and /voice-es (Spanish) are now available globally in opencode."
echo "Restart opencode if it is already open."
echo "Run 'opencode' from any directory, type /voice or /voice-es, and speak."
