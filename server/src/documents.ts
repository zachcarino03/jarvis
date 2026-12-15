// Documents Jarvis writes for Zach (like Claude artifacts): Markdown docs or HTML
// pages, saved in documents/ with every earlier version kept in documents/.versions/.
// They're shown in a sandboxed frame, so a page can't reach Jarvis's API.
import fs from "node:fs";
import path from "node:path";
import { marked } from "marked";
import { config } from "./config.ts";
import { insideRoot } from "./paths.ts";
import { buildPptx, buildXlsx, checkPresentation, checkSpreadsheet, presentationPreview, spreadsheetPreview } from "./office.ts";

/** The real file to download: .xlsx / .pptx for those, otherwise the HTML page. */
export async function documentFile(doc: { id: string; format: DocFormat; title: string; content: string }): Promise<{ name: string; type: string; data: Buffer }> {
    if (doc.format === "xlsx") return { name: `${doc.id}.xlsx`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: await buildXlsx(checkSpreadsheet(JSON.parse(doc.content))) };
    if (doc.format === "pptx") return { name: `${doc.id}.pptx`, type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", data: await buildPptx(checkPresentation(JSON.parse(doc.content))) };
    return { name: `${doc.id}.html`, type: "text/html", data: Buffer.from(documentPage(doc)) };
}

export type DocFormat = "markdown" | "html" | "xlsx" | "pptx";
export interface DocMeta { id: string; title: string; format: DocFormat; updated: string; versions: number }

const dir = () => config.documentsDir;
// Spreadsheets and presentations are kept as the description Jarvis wrote (JSON); the real
// .xlsx / .pptx file is made from it when you download or save it to Google.
const EXT: Record<DocFormat, string> = { markdown: ".md", html: ".html", xlsx: ".xlsx.json", pptx: ".pptx.json" };
const ext = (f: DocFormat) => EXT[f];
const FORMATS: DocFormat[] = ["markdown", "html", "xlsx", "pptx"];
const formatOf = (file: string): DocFormat | null => (file.endsWith(".xlsx.json") ? "xlsx" : file.endsWith(".pptx.json") ? "pptx" : file.endsWith(".html") ? "html" : file.endsWith(".md") ? "markdown" : null);
const idOf = (file: string) => file.replace(/\.(md|html|xlsx\.json|pptx\.json)$/, "");

export function docSlug(title: string) {
    return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "document";
}

function fileFor(id: string): { file: string; format: DocFormat } | null {
    if (!/^[a-z0-9-]{1,60}$/.test(id)) return null;
    for (const format of FORMATS) {
        const file = insideRoot(dir(), id + ext(format));
        if (fs.existsSync(file)) return { file, format };
    }
    return null;
}

function titleOf(content: string, format: DocFormat, fallback: string) {
    if (format === "xlsx" || format === "pptx") { try { return String(JSON.parse(content).title || fallback); } catch { return fallback; } }
    const m = format === "html" ? content.match(/<title>([^<]{1,120})<\/title>/i) : content.match(/^#\s+(.{1,120})$/m);
    return m ? m[1].trim() : fallback;
}

const versionsDir = (id: string) => insideRoot(dir(), path.join(".versions", id));

export function listDocuments(): DocMeta[] {
    if (!fs.existsSync(dir())) return [];
    return fs.readdirSync(dir())
        .filter((f) => /^[a-z0-9-]+\.(md|html|xlsx\.json|pptx\.json)$/.test(f))
        .map((f) => {
            const id = idOf(f);
            const format = formatOf(f)!;
            const full = path.join(dir(), f);
            const vd = versionsDir(id);
            return {
                id, format,
                title: titleOf(fs.readFileSync(full, "utf8"), format, id),
                updated: fs.statSync(full).mtime.toISOString(),
                versions: (fs.existsSync(vd) ? fs.readdirSync(vd).length : 0) + 1
            };
        })
        .sort((a, b) => b.updated.localeCompare(a.updated));
}

/**
 * Delete a document. It isn't gone for good: the file and its older versions move to
 * documents/.trash/ (kept 30 days, then removed), so a slip can be fixed by moving them back.
 */
export function deleteDocument(id: string): { title: string; trashed: string } {
    const f = fileFor(id);
    if (!f) throw new Error("No such document.");
    const title = titleOf(fs.readFileSync(f.file, "utf8"), f.format, id);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const trash = insideRoot(dir(), path.join(".trash", `${id}-${stamp}`));
    fs.mkdirSync(trash, { recursive: true });
    fs.renameSync(f.file, path.join(trash, path.basename(f.file)));
    const vd = versionsDir(id);
    if (fs.existsSync(vd)) fs.renameSync(vd, path.join(trash, "versions"));
    // tidy: anything in the trash older than 30 days goes for good
    const trashRoot = insideRoot(dir(), ".trash");
    for (const name of fs.readdirSync(trashRoot)) {
        const p = path.join(trashRoot, name);
        if (Date.now() - fs.statSync(p).mtimeMs > 30 * 86400000) fs.rmSync(p, { recursive: true, force: true });
    }
    return { title, trashed: path.relative(dir(), trash) };
}

export function readDocument(id: string) {
    const f = fileFor(id);
    if (!f) return null;
    const content = fs.readFileSync(f.file, "utf8");
    return { id, format: f.format, title: titleOf(content, f.format, id), content };
}

/** Create a document, or update one (the old text is kept as a version). */
export function saveDocument(input: { id?: string | null; title: string; format: DocFormat; content: string }): DocMeta & { created: boolean } {
    if (!FORMATS.includes(input.format)) throw new Error("Unknown document format.");
    if (!input.content.trim()) throw new Error("The document is empty.");
    if (input.content.length > 400_000) throw new Error("That document is too big.");
    fs.mkdirSync(dir(), { recursive: true });
    let id = input.id ? docSlug(input.id) : docSlug(input.title);
    const existing = fileFor(id);
    if (!input.id && existing) { // a new document whose name is taken: pick a fresh one
        let n = 2;
        while (fileFor(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
    }
    const prev = input.id ? fileFor(id) : null;
    if (input.id && !prev) throw new Error(`There's no document "${input.id}". Use list_documents.`);
    if (prev) {
        const vd = versionsDir(id);
        fs.mkdirSync(vd, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        fs.copyFileSync(prev.file, path.join(vd, stamp + ext(prev.format)));
        if (prev.format !== input.format) fs.rmSync(prev.file);
    }
    let content = input.content;
    if (input.format === "markdown" && !/^#\s/m.test(content)) content = `# ${input.title}\n\n${content}`;
    if (input.format === "html" && !/<title>/i.test(content)) content = content.replace(/<head>/i, `<head><title>${escapeHtml(input.title)}</title>`);
    fs.writeFileSync(insideRoot(dir(), id + ext(input.format)), content);
    const meta = listDocuments().find((d) => d.id === id)!;
    return { ...meta, created: !prev };
}

export function escapeHtml(s: string) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const DOC_CSS = `
:root { color-scheme: light dark; --bg: #fbfbf9; --fg: #1d2127; --muted: #5d6673; --line: #dfe3e8; --accent: #0b6bcb; --code: #f1f3f5; }
@media (prefers-color-scheme: dark) { :root { --bg: #11161d; --fg: #e6e9ee; --muted: #9aa5b4; --line: #2a323d; --accent: #6cb6ff; --code: #1a212b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 40px 24px 64px; }
h1, h2, h3 { line-height: 1.25; margin: 1.6em 0 .5em; } h1 { font-size: 2em; margin-top: 0; } h2 { font-size: 1.4em; border-bottom: 1px solid var(--line); padding-bottom: .3em; }
a { color: var(--accent); } p, ul, ol, table, pre, blockquote { margin: 0 0 1em; }
code { background: var(--code); padding: .1em .35em; border-radius: 4px; font-size: .9em; }
pre { background: var(--code); padding: 14px 16px; border-radius: 8px; overflow-x: auto; } pre code { padding: 0; background: none; }
table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; } th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; vertical-align: top; } th { background: var(--code); }
blockquote { border-left: 3px solid var(--line); margin-left: 0; padding-left: 14px; color: var(--muted); }
img { max-width: 100%; } hr { border: 0; border-top: 1px solid var(--line); margin: 2em 0; }
@media print { body { background: #fff; color: #000; } main { padding: 0; } }`;

/** The document as a full HTML page (Markdown is rendered and styled). */
export function documentPage(doc: { format: DocFormat; title: string; content: string }) {
    if (doc.format === "xlsx") return spreadsheetPreview(checkSpreadsheet(JSON.parse(doc.content)));
    if (doc.format === "pptx") return presentationPreview(checkPresentation(JSON.parse(doc.content)));
    if (doc.format === "html") return doc.content;
    const body = marked.parse(doc.content, { async: false }) as string;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(doc.title)}</title><style>${DOC_CSS}</style></head><body><main>${body}</main></body></html>`;
}
