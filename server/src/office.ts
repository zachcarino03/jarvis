// Spreadsheets (.xlsx) and presentations (.pptx) Jarvis makes for Zach.
// Jarvis writes a small description (sheets and rows, or slides and bullets); this file
// turns it into a real Office file, and into an HTML preview for the document viewer.
import ExcelJS from "exceljs";

export type Cell = string | number | null;
export interface SheetSpec { name: string; columns: string[]; rows: Cell[][] }
export interface SpreadsheetSpec { title: string; sheets: SheetSpec[] }

export { buildPptx, checkPresentation, presentationPreview, type PresentationSpec, type SlideSpec } from "./slides.ts";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ---------- checking what Jarvis wrote ----------
export function checkSpreadsheet(x: any): SpreadsheetSpec {
    if (!x || typeof x.title !== "string" || !Array.isArray(x.sheets) || !x.sheets.length) throw new Error("A spreadsheet needs a title and at least one sheet.");
    if (x.sheets.length > 20) throw new Error("Up to 20 sheets.");
    const names = new Set<string>();
    const sheets = x.sheets.map((s: any, i: number) => {
        let name = String(s?.name || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || `Sheet${i + 1}`;
        while (names.has(name.toLowerCase())) name = `${name.slice(0, 28)} ${i + 1}`;
        names.add(name.toLowerCase());
        const columns = (Array.isArray(s?.columns) ? s.columns : []).slice(0, 100).map((c: any) => String(c ?? ""));
        const rows = (Array.isArray(s?.rows) ? s.rows : []).slice(0, 5000).map((r: any) =>
            (Array.isArray(r) ? r : []).slice(0, 100).map((c: any) => (typeof c === "number" && Number.isFinite(c) ? c : c === null || c === undefined ? null : String(c).slice(0, 5000))));
        return { name, columns, rows };
    });
    return { title: x.title.slice(0, 120), sheets };
}

// ---------- .xlsx ----------
export async function buildXlsx(spec: SpreadsheetSpec): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = "Jarvis";
    wb.title = spec.title;
    for (const s of spec.sheets) {
        const ws = wb.addWorksheet(s.name, { views: [{ state: "frozen", ySplit: s.columns.length ? 1 : 0 }] });
        if (s.columns.length) {
            const head = ws.addRow(s.columns);
            head.font = { bold: true, color: { argb: "FFFFFFFF" } };
            head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E79" } };
            head.alignment = { vertical: "middle" };
        }
        for (const r of s.rows) {
            ws.addRow(r.map((c) => (typeof c === "string" && c.startsWith("=") && c.length > 1 ? { formula: c.slice(1) } : c)));
        }
        const width = Math.max(s.columns.length, ...s.rows.map((r) => r.length), 0);
        for (let i = 1; i <= width; i++) {
            const longest = Math.max(String(s.columns[i - 1] ?? "").length, ...s.rows.map((r) => (r[i - 1] === null || r[i - 1] === undefined ? 0 : String(r[i - 1]).length)));
            ws.getColumn(i).width = Math.min(60, Math.max(8, longest + 2));
        }
        if (s.columns.length && s.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- previews for the document viewer ----------
const PREVIEW_CSS = `
:root { color-scheme: light dark; --bg:#f4f5f7; --fg:#1d2127; --muted:#5d6673; --line:#d9dee5; --head:#1f4e79; --card:#fff; }
@media (prefers-color-scheme: dark) { :root { --bg:#0e131a; --fg:#e6e9ee; --muted:#9aa5b4; --line:#2a323d; --head:#1f4e79; --card:#151c25; } }
body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif; }
main { max-width:1100px; margin:0 auto; padding:28px 20px 60px; } h1 { font-size:24px; margin:0 0 4px; } .k { color:var(--muted); font-size:12px; margin-bottom:22px; }
h2 { font-size:15px; margin:26px 0 8px; } .wrap { overflow:auto; border:1px solid var(--line); border-radius:8px; background:var(--card); }
table { border-collapse:collapse; font-size:13px; min-width:100%; } th { background:var(--head); color:#fff; text-align:left; position:sticky; top:0; }
th, td { border:1px solid var(--line); padding:5px 9px; white-space:nowrap; } td.n { text-align:right; font-variant-numeric:tabular-nums; } td.f { color:#0b6bcb; font-style:italic; }
.slides { display:grid; gap:18px; } .slide { aspect-ratio:16/9; border-radius:10px; padding:5% 6%; box-sizing:border-box; position:relative; overflow:hidden; box-shadow:0 2px 10px rgba(0,0,0,.15); }
.slide h3 { margin:0 0 .4em; font-size:clamp(16px,2.6vw,30px); } .slide ul { margin:.6em 0 0; padding-left:1.2em; font-size:clamp(11px,1.6vw,19px); } .slide .bar { width:7%; height:5px; margin:.4em 0 .6em; }
.slide .cols { display:grid; grid-template-columns:1fr 1fr; gap:4%; } .slide .num { position:absolute; right:3%; bottom:3%; font-size:11px; opacity:.6; }
.slide.title h3, .slide.section h3 { font-size:clamp(20px,3.6vw,44px); margin-top:14%; } .slide.quote h3 { font-family:Georgia,serif; font-style:italic; font-weight:400; margin-top:10%; }
.notes { font-size:12px; color:var(--muted); margin:-10px 4px 6px; white-space:pre-wrap; }`;

export function spreadsheetPreview(spec: SpreadsheetSpec) {
    const sheets = spec.sheets.map((s) => {
        const head = s.columns.length ? `<tr>${s.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>` : "";
        const body = s.rows.slice(0, 500).map((r) => `<tr>${r.map((c) => typeof c === "number" ? `<td class="n">${c.toLocaleString("en-US")}</td>`
            : typeof c === "string" && c.startsWith("=") ? `<td class="f" title="Calculated when you open the file">${esc(c)}</td>` : `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
        return `<h2>${esc(s.name)}</h2><div class="wrap"><table>${head}${body}</table></div>${s.rows.length > 500 ? `<p class="k">Showing 500 of ${s.rows.length} rows.</p>` : ""}`;
    }).join("");
    return page(spec.title, `Spreadsheet · ${spec.sheets.length} sheet${spec.sheets.length === 1 ? "" : "s"} · formulas (in blue) are calculated when you open the file`, sheets);
}

function page(title: string, sub: string, body: string) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${PREVIEW_CSS}</style></head><body><main><h1>${esc(title)}</h1><div class="k">${esc(sub)}</div>${body}</main></body></html>`;
}
