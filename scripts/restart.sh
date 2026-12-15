#!/bin/bash
# Rebuild the HUD and restart Jarvis (after a git pull).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
(cd "$ROOT" && npm install --no-audit --no-fund >/dev/null && npm run build >/dev/null)
launchctl kickstart -k "gui/$(id -u)/com.zach.jarvis" && echo "✓ Jarvis restarted."
