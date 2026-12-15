#!/bin/bash
# Stops Jarvis and removes it from login items.
LABEL="com.zach.jarvis"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Jarvis autostart removed."
