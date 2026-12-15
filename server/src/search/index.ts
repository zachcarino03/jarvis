// Local recall: a full-text index (SQLite FTS5, built into Node; nothing to install) over
// memory/, Jarvis's documents, project READMEs and saved chats. Searching uses no Claude: BM25
// ranking, a few synonyms, prefix matching, and short snippets so a lookup costs few tokens
// when Claude does read it. Files are re-checked by modified time, so only changes are re-read.
// .env files, keys, node_modules, .git and hidden folders are never read.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { config } from "../config.ts";
import { listProjectFolders } from "../projects.ts";

const require = createRequire(import.meta.url);
type DB = any;
let db: DB | null = null, lastRefresh = 0;
export const CHAT_LOG = () => path.join(config.dataDir, "chats.jsonl");

function open(): DB | null {
    if (db) return db;
    if (!config.memoryIndex) return null;
    let Sqlite: any;
    try {
        const origEmit = process.emitWarning; (process as any).emitWarning = () => {}; // "SQLite is experimental"
        try { Sqlite = require("node:sqlite").DatabaseSync; } finally { (process as any).emitWarning = origEmit; }
    } catch { console.log("Memory search needs Node 22.13 or newer (node:sqlite)."); return null; }
    db = new Sqlite(path.join(config.dataDir, "search.db"));
    db.exec(`CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, mtime REAL, size INTEGER, offset INTEGER DEFAULT 0);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(title, body, source UNINDEXED, kind UNINDEXED, date UNINDEXED, tokenize='porter unicode61');`);
    return db;
}
export function closeIndex() { try { db?.close(); } catch { /* ignore */ } db = null; lastRefresh = 0; }

// ---------- what gets indexed ----------
const SECRET = /(^|\/)\.env(\.|$)|\.(pem|key|p12|pfx)$|id_rsa|credentials|secret|token/i;
function walk(dir: string, ok: (f: string) => boolean, out: string[] = [], depth = 0): string[] {
    if (depth > 6 || !fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, ok, out, depth + 1);
        else if (e.isFile() && ok(e.name) && !SECRET.test(p)) out.push(p);
    }
    return out;
}
interface Source { file: string; kind: "memory" | "document" | "project" | "chat"; label: string }
function sources(): Source[] {
    const out: Source[] = [];
    for (const f of walk(config.memoryDir, (n) => n.endsWith(".md"))) out.push({ file: f, kind: "memory", label: `memory/${path.relative(config.memoryDir, f)}` });
    for (const f of walk(config.documentsDir, (n) => /\.(md|html|xlsx\.json|pptx\.json)$/.test(n))) out.push({ file: f, kind: "document", label: `documents/${path.basename(f)}` });
    for (const p of listProjectFolders()) {
        const f = ["README.md", "readme.md", "Readme.md"].map((n) => path.join(config.projectsDir, p, n)).find((x) => fs.existsSync(x));
        if (f && !SECRET.test(f)) out.push({ file: f, kind: "project", label: `${p}/README.md` });
    }
    if (config.chatLog && fs.existsSync(CHAT_LOG())) out.push({ file: CHAT_LOG(), kind: "chat", label: "chats" });
    return out;
}

/** Plain text of a file Jarvis indexes. */
function textOf(file: string): string {
    const raw = fs.readFileSync(file, "utf8").slice(0, 400_000);
    if (file.endsWith(".html")) return raw.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<(h[1-3])[^>]*>/gi, "\n## ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    if (file.endsWith(".json")) {
        const strings: string[] = [];
        const take = (x: any) => { if (typeof x === "string") strings.push(x); else if (Array.isArray(x)) x.forEach(take); else if (x && typeof x === "object") Object.values(x).forEach(take); };
        try { take(JSON.parse(raw)); } catch { /* skip */ }
        return strings.join("\n");
    }
    return raw;
}
/** Split by headings, then into ~500-word pieces. */
export function chunk(text: string, fallbackTitle: string): { title: string; body: string }[] {
    const out: { title: string; body: string }[] = [];
    let title = fallbackTitle, buf: string[] = [];
    const flush = () => {
        const words = buf.join("\n").split(/\s+/).filter(Boolean);
        for (let i = 0; i < words.length; i += 500) out.push({ title, body: words.slice(i, i + 500).join(" ") });
        buf = [];
    };
    for (const line of text.split("\n")) {
        const h = line.match(/^#{1,3}\s+(.+)/);
        if (h) { flush(); title = h[1].replace(/\*\*/g, "").trim().slice(0, 120) || fallbackTitle; }
        else buf.push(line);
    }
    flush();
    return out.filter((c) => c.body.length > 2 || c.title !== fallbackTitle);
}

/** Bring the index up to date: only new or changed files are read. */
export function refreshIndex(force = false) {
    const d = open(); if (!d) return { ok: false, files: 0, changed: 0 };
    if (!force && Date.now() - lastRefresh < 30_000) return { ok: true, files: -1, changed: 0 };
    lastRefresh = Date.now();
    const src = sources();
    const known = new Map<string, any>(d.prepare("SELECT * FROM files").all().map((r: any) => [r.path, r]));
    const ins = d.prepare("INSERT INTO chunks (title, body, source, kind, date) VALUES (?, ?, ?, ?, ?)");
    const del = d.prepare("DELETE FROM chunks WHERE source = ?");
    const up = d.prepare("INSERT OR REPLACE INTO files (path, mtime, size, offset) VALUES (?, ?, ?, ?)");
    let changed = 0;
    d.exec("BEGIN");
    try {
        for (const s of src) {
            const st = fs.statSync(s.file); const k = known.get(s.file);
            known.delete(s.file);
            if (k && k.mtime === st.mtimeMs && k.size === st.size) continue;
            changed++;
            if (s.kind === "chat") {
                // Append-only: index the new lines; start over if the file shrank.
                let from = k && st.size >= k.size ? Number(k.offset) : 0;
                if (from === 0) del.run(s.label);
                const fd = fs.openSync(s.file, "r"); const buf = Buffer.alloc(st.size - from);
                fs.readSync(fd, buf, 0, buf.length, from); fs.closeSync(fd);
                const text = buf.toString("utf8"); const end = text.lastIndexOf("\n") + 1;
                for (const line of text.slice(0, end).split("\n")) {
                    if (!line) continue;
                    try { const c = JSON.parse(line); ins.run(`Chat ${String(c.at).slice(0, 10)}`, `Zach: ${c.user}\nJarvis: ${c.reply}`.slice(0, 4000), s.label, "chat", String(c.at).slice(0, 10)); } catch { /* skip */ }
                }
                up.run(s.file, st.mtimeMs, from + Buffer.byteLength(text.slice(0, end)), from + Buffer.byteLength(text.slice(0, end)));
                continue;
            }
            del.run(s.label);
            const date = new Date(st.mtimeMs).toISOString().slice(0, 10);
            for (const c of chunk(textOf(s.file), path.basename(s.file).replace(/\.(md|html|xlsx\.json|pptx\.json)$/, ""))) ins.run(c.title, c.body, s.label, s.kind, date);
            up.run(s.file, st.mtimeMs, st.size, 0);
        }
        for (const [gone] of known) { // deleted files leave the index
            d.prepare("DELETE FROM files WHERE path = ?").run(gone);
            del.run(labelFor(gone));
        }
        d.exec("COMMIT");
    } catch (e) { d.exec("ROLLBACK"); throw e; }
    return { ok: true, files: src.length, changed };
}
function labelFor(file: string) {
    if (file.startsWith(config.memoryDir)) return `memory/${path.relative(config.memoryDir, file)}`;
    if (file.startsWith(config.documentsDir)) return `documents/${path.basename(file)}`;
    if (file === CHAT_LOG()) return "chats";
    return `${path.basename(path.dirname(file))}/README.md`;
}

// ---------- searching ----------
const STOP = new Set("a an and are about as at be by did do does for from had has have how i in is it me my of on or so that the this to was we what when where which who why will with you your did decide".split(" ").filter((w) => w !== "decide"));
const SYNONYMS: Record<string, string[]> = {
    uni: ["university"], university: ["uni", "college"], college: ["university", "uni"],
    decide: ["decided", "decision", "chose", "plan"], decided: ["decide", "decision", "chose"], decision: ["decided", "decide"],
    deadline: ["due", "deadlines"], due: ["deadline"], app: ["application", "project"], application: ["app", "apply"],
    visa: ["embassy"], embassy: ["visa"], essay: ["statement"], statement: ["essay"], js: ["javascript"], ts: ["typescript"]
};
export function buildQuery(q: string, mode: "and" | "or" = "and"): string | null {
    const terms = (q.toLowerCase().match(/[a-z0-9]+/g) || []).filter((t) => !STOP.has(t) && t.length > 1).slice(0, 8);
    if (!terms.length) return null;
    const group = (t: string) => { const all = [t, ...(SYNONYMS[t] || [])]; const parts = all.map((x) => `"${x}"*`); return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0]; };
    return terms.map(group).join(mode === "and" ? " AND " : " OR ");
}
export interface Hit { source: string; title: string; date: string; kind: string; snippet: string }
export function searchMemory(q: string, limit = 5): { results: Hit[]; note?: string } {
    const d = open();
    if (!d) return { results: [], note: config.memoryIndex ? "Search needs Node 22.13+ on this Mac." : "Memory search is off (JARVIS_MEMORY_INDEX=off)." };
    refreshIndex();
    const n = Math.min(10, Math.max(1, Number(limit) || 5));
    const stmt = d.prepare(`SELECT source, title, date, kind, snippet(chunks, 1, '«', '»', '…', 40) AS snippet FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks, 5.0, 1.0) LIMIT ?`);
    for (const mode of ["and", "or"] as const) {
        const m = buildQuery(q, mode); if (!m) break;
        const rows = stmt.all(m, n) as Hit[];
        if (rows.length) return { results: rows.map((r) => ({ ...r, snippet: String(r.snippet).replace(/\s+/g, " ").slice(0, 300) })), ...(mode === "or" ? { note: "No note has all the words; these match some of them." } : {}) };
    }
    return { results: [], note: "Nothing in memory, documents, project READMEs or past chats matches that." };
}

/** Save one exchange so it can be searched later (only on this Mac). */
export function logChat(conversationId: string, user: string, reply: string) {
    if (!config.chatLog) return;
    try { fs.appendFileSync(CHAT_LOG(), JSON.stringify({ at: new Date().toISOString(), conversationId, user: user.slice(0, 4000), reply: reply.slice(0, 4000) }) + "\n", { mode: 0o600 }); } catch { /* ignore */ }
}

export function startIndex() {
    if (!config.memoryIndex) return;
    setTimeout(() => { try { const r = refreshIndex(true); if (r.ok) console.log(`Memory search ready (${r.files} sources).`); } catch (e: any) { console.log(`Memory index failed: ${e.message}`); } }, 5000);
}
