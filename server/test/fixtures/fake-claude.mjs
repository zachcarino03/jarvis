#!/usr/bin/env node
// Test stand-in for `claude -p --chrome`: asks Jarvis's hook about three tool calls,
// then reports what it was allowed to do, in Claude Code's stream-json format.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const hook = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/gate-hook.mjs");
const ask = (tool_name, tool_input) => JSON.parse(execFileSync(process.execPath, [hook], { input: JSON.stringify({ tool_name, tool_input }), env: process.env }).toString()).hookSpecificOutput.permissionDecision;
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const chrome = process.argv.includes("--chrome");
out({ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555" });
const nav = ask("mcp__claude-in-chrome__navigate", { url: "https://slides.google.com" });
const bash = ask("Bash", { command: "ls" });
out({ type: "assistant", message: { content: [{ type: "tool_use", id: "n1", name: "mcp__claude-in-chrome__navigate", input: { url: "https://slides.google.com" } }] } });
out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "n1", content: "ok" }] } });
const js = ask("mcp__claude-in-chrome__javascript_tool", { text: "document.title" });
out({ type: "result", subtype: "success", is_error: false, session_id: "11111111-2222-3333-4444-555555555555", result: `chrome=${chrome} navigate=${nav} bash=${bash} javascript=${js}. Done: https://docs.google.com/presentation/d/abc` });
