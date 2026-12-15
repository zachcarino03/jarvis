#!/usr/bin/env node
// Claude Code calls this before every tool during a Jarvis build (Pro mode).
// It asks the Jarvis server whether the tool may run; risky commands wait for Zach's
// ALLOW / DENY card. Anything that goes wrong means "deny" (fail closed).
import http from "node:http";

const deny = (reason) => out("deny", reason);
function out(decision, reason) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
    process.exit(0);
}

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
    let input;
    try { input = JSON.parse(raw); } catch { return deny("Jarvis couldn't read this tool call."); }
    const url = process.env.JARVIS_HOOK_URL, token = process.env.JARVIS_HOOK_TOKEN;
    if (!url || !token) return deny("Not running inside a Jarvis build.");
    const body = JSON.stringify({ token, tool_name: input.tool_name, tool_input: input.tool_input });
    // http.request (not fetch): no built-in 5-minute timeout while Zach decides.
    const req = http.request(url, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
            try {
                const d = JSON.parse(data);
                d.allow ? out("allow", "Allowed by Jarvis.") : deny(d.message || "Jarvis said no.");
            } catch { deny("Jarvis gave an unreadable answer."); }
        });
    });
    req.on("error", () => deny("Couldn't reach the Jarvis server."));
    req.setTimeout(11 * 60 * 1000, () => { req.destroy(); deny("No answer in time."); });
    req.end(body);
});
