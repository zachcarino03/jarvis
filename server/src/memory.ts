// Jarvis's memory: plain Markdown files in memory/. Reading is free;
// every change goes through an approval card (approvals.ts).
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { insideRoot } from "./paths.ts";

export interface MemoryFile { path: string; bytes: number; updated: string }

export function listMemory(): MemoryFile[] {
    const out: MemoryFile[] = [];
    const walk = (dir: string) => {
        if (!fs.existsSync(dir)) return;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.name.endsWith(".md")) {
                const st = fs.statSync(full);
                out.push({ path: path.relative(config.memoryDir, full), bytes: st.size, updated: st.mtime.toISOString() });
            }
        }
    };
    walk(config.memoryDir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function memoryPath(rel: string): string {
    if (!/\.md$/.test(rel)) throw new Error("Memory files are Markdown (.md).");
    return insideRoot(config.memoryDir, rel);
}

export function readMemory(rel: string): string | null {
    const p = memoryPath(rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

// Everything Jarvis should know at the start of a conversation (kept to a sane size).
// Main files (me.md, college.md, schedule.md, ...) go in whole. Project notes and idea specs
// go in as one line each (Jarvis reads the full note with read_memory when it needs it):
// a smaller first message means a faster first answer.
export function memoryContext(maxChars = 60000): string {
    const files = listMemory().filter((f) => !/README\.md$/.test(f.path));
    const order = (p: string) => (p === "me.md" ? 0 : p === "college.md" ? 1 : 2);
    files.sort((a, b) => order(a.path) - order(b.path) || a.path.localeCompare(b.path));
    const notes = files.filter((f) => /^(projects|ideas)\//.test(f.path));
    let out = "";
    if (notes.length) {
        out += `\n<memory_index note="One line per note; read_memory for the full note.">\n`;
        for (const f of notes) out += `- ${f.path}: ${summaryLine(readMemory(f.path) || "")}\n`;
        out += `</memory_index>\n`;
    }
    for (const f of files.filter((x) => !notes.includes(x))) {
        const body = readMemory(f.path) || "";
        const block = `\n<memory_file path="${f.path}">\n${body.trim()}\n</memory_file>\n`;
        if (out.length + block.length > maxChars) { out += `\n(more memory files not shown: use read_memory)\n`; break; }
        out += block;
    }
    return out;
}

function summaryLine(text: string) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const title = (lines.find((l) => l.startsWith("#")) || "").replace(/^#+\s*/, "");
    const what = lines.find((l) => /what it is|^-\s/i.test(l) && !l.startsWith("#")) || "";
    return `${title}${what ? ` (${what.replace(/^[-*]\s*/, "").replace(/\*\*/g, "").slice(0, 140)})` : ""}`.slice(0, 200);
}

// Parses the deadlines table and open items out of college.md for the HUD panel.
export function collegeSummary() {
    const text = readMemory("college.md") || "";
    const section = (title: RegExp) => {
        const m = text.split(/\n(?=## )/).find((s) => title.test(s.split("\n")[0]));
        return m || "";
    };
    const timeline = section(/^## Deadlines/i).split("\n")
        .filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*When\s*\|/i.test(l))
        .map((l) => l.split("|").map((c) => c.trim()).filter(Boolean))
        .filter((c) => c.length >= 2)
        .map(([when, what]) => ({ when, what, ...dueDate(when) }));
    const openItems = section(/^## Open items/i).split("\n")
        .map((l) => l.match(/^\s*\d+\.\s+(.*)$/)?.[1])
        .filter((x): x is string => !!x);
    const target = (text.match(/## Main target:\s*(.+)/) || [])[1] || null;
    return { target, timeline, openItems, hasFile: !!text };
}

// ---------- deadline dates ----------
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SEASONS: Record<string, number> = { spring: 2, summer: 5, fall: 8, autumn: 8, winter: 11 };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Best-effort date for a timeline entry like "By 1 May 2027", "~Apr–May 2027", "May/June 2027"
 * or "Fall 2027". Month-only entries use the end of the last month mentioned and are marked
 * approximate. Entries without a year ("Now", "After graduation") get no date.
 */
export function dueDate(when: string, today = new Date()): { date: string | null; approx: boolean; daysLeft: number | null } {
    const none = { date: null, approx: false, daysLeft: null };
    const year = when.match(/\b(20\d\d)\b/)?.[1];
    if (!year) return none;
    const lower = when.toLowerCase();
    let d: Date | null = null;
    let approx = /~|approx|around|about|early|mid|late/.test(lower);
    const full = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(20\d\d)\b/) ||
        lower.match(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b/);
    if (full) {
        const [day, mon] = /^\d/.test(full[1]) ? [Number(full[1]), full[2]] : [Number(full[2]), full[1]];
        const m = MONTHS.indexOf(mon.slice(0, 3));
        if (m >= 0 && day >= 1 && day <= 31) d = new Date(Number(year), m, day);
    }
    if (!d) {
        const months = [...lower.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g)].map((x) => MONTHS.indexOf(x[1]));
        const season = Object.keys(SEASONS).find((k) => lower.includes(k));
        if (months.length) d = new Date(Number(year), Math.max(...months) + 1, 0); // last day of the latest month
        else if (season) d = new Date(Number(year), SEASONS[season], 1);
        else return none;
        approx = true;
    }
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return { date: iso(d), approx, daysLeft: Math.round((d.getTime() - start.getTime()) / 86400000) };
}
