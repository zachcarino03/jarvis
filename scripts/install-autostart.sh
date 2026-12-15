#!/bin/bash
# Starts Zach's Jarvis automatically when you log in to this Mac (and restarts it
# if it ever stops). Run once:  bash scripts/install-autostart.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node || true)"
LABEL="com.zach.jarvis"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ -z "$NODE" ]; then echo "Node.js isn't installed (or not on PATH). Install it from nodejs.org first."; exit 1; fi
if [ ! -f "$ROOT/.env" ]; then echo "Create $ROOT/.env first (copy .env.example and add your keys)."; exit 1; fi
if [ ! -d "$ROOT/node_modules" ]; then echo "Run 'npm install' in $ROOT first."; exit 1; fi

echo "Building the HUD…"
(cd "$ROOT" && npm run build >/dev/null)
mkdir -p "$ROOT/data" "$HOME/Library/LaunchAgents"

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>--import</string>
    <string>tsx</string>
    <string>server/src/index.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(dirname "$NODE"):/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$ROOT/data/server.log</string>
  <key>StandardErrorPath</key><string>$ROOT/data/server.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 2
if curl -s -o /dev/null -H "Host: localhost:4545" http://127.0.0.1:4545/api/status; then
  echo "✓ Jarvis is running at http://localhost:4545 and will start every time you log in."
  echo "  Logs: $ROOT/data/server.log"
else
  echo "Jarvis didn't answer yet — check $ROOT/data/server.log"
fi
