// A small saved record of each chat: what Zach said, what Jarvis replied, and the tool calls in
// between (with their inputs and outputs, cut short). It's written to data/history/ so it
// survives restarts, and the last N messages go back to Jarvis only when a fresh Claude session
// or conversation starts: that's when it would otherwise forget its own earlier work. A live
// session already holds its own history, so nothing is added to every message.
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";

export interface HistoryEntry { at: string; role: "user" | "assistant" | "tool"; text?: string; name?: string; input?: string; output?: string }
const dir = () => path.join(config.dataDir, "history");
const fileFor = (cid: string) => path.join(dir(), `${cid.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "default"}.jsonl`);
const MAX_LINES = 400;

let current = "default";
/** The conversation tool calls are recorded under (set at the start of each turn). */
export const setConversation = (cid: string) => { current = cid; };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…(+${s.length - n} chars)` : s);
const line = (e: HistoryEntry) => JSON.stringify(e) + "\n";

function append(cid: string, e: Omit<HistoryEntry, "at">) {
    if (config.historyMessages <= 0) return;
    try {
        fs.mkdirSync(dir(), { recursive: true });
        const f = fileFor(cid);
        fs.appendFileSync(f, line({ at: new Date().toISOString(), ...e }), { mode: 0o600 });
        if (fs.statSync(f).size > 400_000) { // keep the file small: only the newest lines matter
            const lines = fs.readFileSync(f, "utf8").trim().split("\n");
            fs.writeFileSync(f, lines.slice(-MAX_LINES).join("\n") + "\n", { mode: 0o600 });
        }
    } catch { /* history is a convenience; never break a reply over it */ }
}
export const recordMessage = (cid: string, role: "user" | "assistant", text: string) => append(cid, { role, text: clip(String(text), 3000) });
export function recordTool(name: string, input: unknown, output: unknown) {
    let out: string;
    if (output && typeof output === "object" && Array.isArray((output as any).__blocks)) out = "[image]";
    else { try { out = JSON.stringify(output) ?? ""; } catch { out = String(output); } }
    let inp = ""; try { inp = JSON.stringify(input) ?? ""; } catch { /* ignore */ }
    append(current, { role: "tool", name, input: clip(inp, 400), output: clip(out, 600) });
}
export function clearHistory(cid: string) { try { fs.rmSync(fileFor(cid), { force: true }); } catch { /* ignore */ } }

function load(cid: string): HistoryEntry[] {
    try { return fs.readFileSync(fileFor(cid), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

/**
 * The last `historyMessages` messages (Zach's and Jarvis's) with the tool calls between them,
 * as text for the start of a fresh session. Empty string when there's nothing. Capped at
 * `historyChars` characters, dropping the oldest lines first.
 */
export function historyBlock(cid: string, n = config.historyMessages, maxChars = config.historyChars): string {
    if (n <= 0) return "";
    const all = load(cid);
    let seen = 0, start = all.length;
    for (let i = all.length - 1; i >= 0 && seen < n; i--) { start = i; if (all[i].role !== "tool") seen++; }
    const lines = all.slice(start).map((e) => e.role === "user" ? `Zach: ${clip(e.text || "", 800)}`
        : e.role === "assistant" ? `Jarvis: ${clip(e.text || "", 800)}`
        : `[tool ${e.name} ${e.input || ""}] -> ${e.output || ""}`);
    if (!lines.length) return "";
    let total = lines.reduce((a, l) => a + l.length + 1, 0);
    while (lines.length > 1 && total > maxChars) total -= lines.shift()!.length + 1;
    return `<recent_history note="Earlier in this chat, oldest first, with your tool calls. Long text is cut: read_document and read_pending_edits have the full text.">\n${lines.join("\n")}\n</recent_history>`;
}
