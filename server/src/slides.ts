// Slide decks (.pptx) with a real design system: big bold headlines, a small label above
// each title, rounded cards (one can be dark to stand out), huge numbers, step flows, tag
// chips, progress bars, speech-bubble rows, and a footer with the brand and presenter.
// Jarvis picks a layout per slide and fills in the content; this file does the design, the
// .pptx (pptxgenjs) and an HTML preview that matches it.
import PptxGenJSModule from "pptxgenjs";
// pptxgenjs ships CommonJS; under Node ESM the class may sit on .default.
const PptxGenJS: any = (PptxGenJSModule as any).default ?? PptxGenJSModule;

export const LAYOUTS = [
    "title",      // cover: big title, accent tagline, short description, people (items: title=name, body=role), a tinted panel
    "statement",  // dark: one huge headline; optional speech-bubble rows (items: label + body)
    "stat",       // a dark card with one huge number (stat) + cards beside it (items: title + body)
    "split",      // bold statement on the left, accent tagline; tinted panel on the right with bullets or a stat
    "cards",      // 2-6 cards in a grid (items: title, body, value = big number on top, label = ✓/✗/short tag; numbered = 1,2,3 badges; highlight = index of the dark card; rows = label/value lines)
    "steps",      // a left-to-right process (items: title + body), optional callout band (body)
    "panels",     // two panels: left light with bullets, right dark with chips (items: title)
    "bars",       // dark: a big number + tagline on the left; labelled progress bars on the right (items: title, value = text, percent)
    "closing",    // dark, centred: title, tagline, a line, a pill button (cta), small credits (body)
    "section", "bullets", "two_column", "quote"
] as const;
export type SlideLayout = (typeof LAYOUTS)[number];

export interface Item { title: string; body: string; value: string; label: string; percent: number | null; rows: { label: string; value: string }[] }
export interface SlideSpec {
    layout: SlideLayout; eyebrow: string; title: string; subtitle: string; body: string;
    bullets: string[]; bullets_right: string[]; items: Item[];
    stat: { value: string; caption: string; source: string } | null;
    numbered: boolean; highlight: number | null; cta: string; speaker: string; notes: string | null;
}
export interface PresentationSpec { title: string; subtitle: string | null; theme: "light" | "dark"; accent: string; brand: string; font: string; slides: SlideSpec[] }

const str = (v: any, max = 400) => (v === null || v === undefined ? "" : String(v)).slice(0, max);
const list = (a: any, n = 12, max = 400) => (Array.isArray(a) ? a : []).slice(0, n).map((b: any) => str(b, max)).filter(Boolean);
const FONTS = ["Poppins", "Montserrat", "Inter", "Helvetica Neue", "Avenir Next", "Arial"];

export function checkPresentation(x: any): PresentationSpec {
    if (!x || typeof x.title !== "string" || !Array.isArray(x.slides) || !x.slides.length) throw new Error("A presentation needs a title and at least one slide.");
    if (x.slides.length > 60) throw new Error("Up to 60 slides.");
    const accent = /^#?[0-9a-f]{6}$/i.test(String(x.accent || "")) ? String(x.accent).replace("#", "").toUpperCase() : "00A6A6";
    return {
        title: str(x.title, 120), subtitle: x.subtitle ? str(x.subtitle, 200) : null,
        theme: x.theme === "dark" ? "dark" : "light", accent,
        brand: str(x.brand || x.title, 40), font: FONTS.includes(x.font) ? x.font : "Poppins",
        slides: x.slides.map((s: any) => ({
            layout: (LAYOUTS as readonly string[]).includes(s?.layout) ? s.layout : "bullets",
            eyebrow: str(s?.eyebrow, 40), title: str(s?.title, 200), subtitle: str(s?.subtitle, 200), body: str(s?.body, 600),
            bullets: list(s?.bullets), bullets_right: list(s?.bullets_right),
            items: (Array.isArray(s?.items) ? s.items : []).slice(0, 8).map((i: any) => ({
                title: str(i?.title, 80), body: str(i?.body, 240), value: str(i?.value, 24), label: str(i?.label, 30),
                percent: typeof i?.percent === "number" && Number.isFinite(i.percent) ? Math.max(0, Math.min(100, i.percent)) : null,
                rows: (Array.isArray(i?.rows) ? i.rows : []).slice(0, 6).map((r: any) => ({ label: str(r?.label, 40), value: str(r?.value, 24) }))
            })),
            stat: s?.stat && s.stat.value ? { value: str(s.stat.value, 20), caption: str(s.stat.caption, 160), source: str(s.stat.source, 80) } : null,
            numbered: !!s?.numbered,
            highlight: typeof s?.highlight === "number" && s.highlight >= 0 ? Math.floor(s.highlight) : null,
            cta: str(s?.cta, 40), speaker: str(s?.speaker, 40), notes: s?.notes ? str(s.notes, 4000) : null
        }))
    };
}

// ---------- colours ----------
const mix = (hex: string, withHex: string, t: number) => {
    const a = hex.match(/../g)!.map((h) => parseInt(h, 16)), b = withHex.match(/../g)!.map((h) => parseInt(h, 16));
    return a.map((v, i) => Math.round(v * (1 - t) + b[i] * t).toString(16).padStart(2, "0")).join("").toUpperCase();
};
function palette(spec: PresentationSpec) {
    const navy = "111B33", accent = spec.accent;
    return {
        navy, accent, warm: "FFB23F", white: "FFFFFF",
        ink: "111B33", muted: "5D6B80", card: "F3F6F9", tint: mix(accent, "FFFFFF", 0.84),
        darkCard: "1E2C4A", darkMuted: "AAB6C8",
        lightBg: spec.theme === "dark" ? navy : "FFFFFF"
    };
}

// ---------- .pptx ----------
const W = 13.333, H = 7.5, MX = 0.8;

/** The biggest font size (≤ max) at which the text fits the box, estimated from word lengths. */
export function fitSize(text: string, w: number, h: number, max: number, min = 10, bold = false) {
    const words = String(text).split(/\s+/).filter(Boolean);
    for (let size = max; size > min; size -= 1) {
        const charW = (size / 72) * (bold ? 0.6 : 0.55), lineH = (size / 72) * 1.22;
        let lines = 1, line = 0;
        for (const word of words) {
            const ww = (word.length + 1) * charW;
            if (line + ww > w && line > 0) { lines++; line = ww; } else line += ww;
        }
        if (lines * lineH <= h) return size;
    }
    return min;
}

export async function buildPptx(spec: PresentationSpec): Promise<Buffer> {
    const pptx = new PptxGenJS();
    pptx.layout = "LAYOUT_WIDE";
    pptx.title = spec.title;
    pptx.author = "Zach Cariño";
    const c = palette(spec);
    const F = spec.font;
    const RR = pptx.ShapeType.roundRect;

    spec.slides.forEach((s, idx) => {
        const slide = pptx.addSlide();
        const dark = ["statement", "bars", "closing", "section"].includes(s.layout) || (spec.theme === "dark" && !["title"].includes(s.layout));
        const bg = s.layout === "section" ? c.accent : dark ? c.navy : "FFFFFF";
        slide.background = { color: bg };
        const ink = dark ? c.white : c.ink, muted = dark ? c.darkMuted : c.muted, card = dark ? c.darkCard : c.card;
        const text = (t: string, o: any) => t && slide.addText(t, { fontFace: F, color: ink, margin: 0, valign: "top", ...o, fontSize: o.fontSize && o.w && o.h ? fitSize(t, o.w, o.h, o.fontSize, 9, !!o.bold) : o.fontSize });
        const box = (o: any, fill: string, r = 0.12) => slide.addShape(RR, { ...o, fill: { color: fill }, line: { color: fill }, rectRadius: r });
        const head = (top = 0.55) => {
            if (s.eyebrow) text(s.eyebrow.toUpperCase(), { x: MX, y: top, w: 9, h: 0.35, fontSize: 14, bold: true, color: c.accent, charSpacing: 1 });
            text(s.title, { x: MX, y: top + (s.eyebrow ? 0.38 : 0), w: W - 2 * MX, h: 1.0, fontSize: 38, bold: true });
            return top + (s.eyebrow ? 0.38 : 0) + 1.25;
        };
        const footer = () => {
            text(spec.brand, { x: MX, y: 6.85, w: 4, h: 0.35, fontSize: 13, bold: true, color: c.accent });
            if (s.speaker) text(s.speaker, { x: W - MX - 4, y: 6.85, w: 4, h: 0.35, fontSize: 12, color: muted, align: "right" });
        };
        const bulletList = (items: string[], o: any) => {
            if (!items.length) return;
            const max = o.fontSize || 18;
            // Each bullet starts a new line, so size against the bullets one by one.
            let size = max;
            while (size > 11 && items.reduce((sum, b) => sum + (fitSize(b, o.w - 0.3, 99, size) === size ? Math.ceil((b.length * (size / 72) * 0.55) / (o.w - 0.3)) || 1 : 3) * (size / 72) * 1.22 + (size / 72) * 0.6, 0) > o.h) size--;
            slide.addText(items.map((b) => ({ text: b, options: { bullet: { indent: 16 }, paraSpaceAfter: 8 } })), { fontFace: F, color: ink, margin: 0, valign: "top", ...o, fontSize: size });
        };

        switch (s.layout) {
            case "title": {
                slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.17, h: H, fill: { color: c.accent }, line: { color: c.accent } });
                text(s.title || spec.title, { x: MX + 0.1, y: 1.3, w: 6.6, h: 1.4, fontSize: 60, bold: true });
                text(s.subtitle || spec.subtitle || "", { x: MX + 0.1, y: 2.65, w: 6.6, h: 0.7, fontSize: 28, color: c.accent });
                text(s.body, { x: MX + 0.1, y: 3.45, w: 6.4, h: 0.9, fontSize: 18, color: c.muted });
                s.items.slice(0, 6).forEach((p, i) => {
                    const x = MX + 0.1 + (i % 2) * 3.1, y = 4.55 + Math.floor(i / 2) * 0.66;
                    text(p.title, { x, y, w: 3, h: 0.32, fontSize: 16, bold: true });
                    text(p.body, { x, y: y + 0.3, w: 3, h: 0.3, fontSize: 12, color: c.muted });
                });
                box({ x: 7.6, y: 1.4, w: 5.1, h: 4.6 }, c.tint, 0.1);
                if (s.stat) {
                    text(s.stat.value, { x: 7.9, y: 2.5, w: 4.5, h: 1.3, fontSize: 60, bold: true, color: c.accent, align: "center" });
                    text(s.stat.caption, { x: 7.9, y: 3.9, w: 4.5, h: 0.9, fontSize: 16, color: c.ink, align: "center" });
                } else {
                    slide.addShape(pptx.ShapeType.ellipse, { x: 8.9, y: 2.3, w: 2.5, h: 2.5, fill: { color: c.accent, transparency: 15 }, line: { color: c.accent, transparency: 15 } });
                    slide.addShape(pptx.ShapeType.ellipse, { x: 10.2, y: 3.6, w: 1.5, h: 1.5, fill: { color: c.navy }, line: { color: c.navy } });
                }
                break;
            }
            case "statement": {
                text(s.title, { x: MX, y: 0.9, w: W - 2 * MX, h: 2.4, fontSize: 54, bold: true, color: c.white });
                if (s.body) text(s.body, { x: MX, y: 3.3, w: 10, h: 0.6, fontSize: 20, color: c.darkMuted });
                s.items.slice(0, 4).forEach((b, i) => {
                    const x = 1.2 + i * 2.4, y = 3.4 + i * 1.1, w = 6.3;
                    box({ x, y, w, h: 0.9 }, c.darkCard, 0.5);
                    text(b.label, { x: x + 0.35, y: y + 0.27, w: 1.9, h: 0.4, fontSize: 18, bold: true, color: i === 2 ? c.warm : c.accent });
                    text(b.body, { x: x + 2.25, y: y + 0.27, w: w - 2.5, h: 0.4, fontSize: 18, color: c.white });
                });
                break;
            }
            case "stat": {
                const y = head();
                box({ x: MX, y, w: 4.2, h: 4.3 }, c.navy, 0.12);
                if (s.stat) {
                    text(s.stat.value, { x: MX + 0.35, y: y + 0.4, w: 3.6, h: 1.1, fontSize: 54, bold: true, color: c.accent });
                    text(s.stat.caption, { x: MX + 0.35, y: y + 1.6, w: 3.5, h: 1.4, fontSize: 20, color: c.white });
                    text(s.stat.source, { x: MX + 0.35, y: y + 3.6, w: 3.5, h: 0.4, fontSize: 11, color: c.darkMuted });
                }
                const items = s.items.slice(0, 4), gap = 0.18, h = (4.3 - gap * (items.length - 1)) / Math.max(1, items.length);
                items.forEach((it, i) => {
                    const yy = y + i * (h + gap);
                    box({ x: MX + 4.5, y: yy, w: 7.25, h }, c.card, 0.08);
                    slide.addShape(pptx.ShapeType.rect, { x: MX + 4.5, y: yy, w: 0.1, h, fill: { color: c.accent }, line: { color: c.accent } });
                    text(it.title, { x: MX + 4.9, y: yy + 0.2, w: 6.6, h: 0.45, fontSize: 22, bold: true, color: c.ink });
                    text(it.body, { x: MX + 4.9, y: yy + 0.7, w: 6.6, h: h - 0.8, fontSize: 16, color: c.muted });
                });
                footer();
                break;
            }
            case "split": {
                const y = head();
                text(s.body, { x: MX, y: y + 0.2, w: 5.6, h: 2.2, fontSize: 30, bold: true });
                text(s.subtitle, { x: MX, y: y + 2.6, w: 5.6, h: 1.3, fontSize: 24, bold: true, color: c.accent });
                box({ x: 6.6, y: y - 0.35, w: 6, h: 4.6 }, dark ? c.darkCard : c.tint, 0.1);
                if (s.stat) {
                    text(s.stat.value, { x: 6.9, y: y + 0.6, w: 5.4, h: 1.3, fontSize: 60, bold: true, color: c.accent, align: "center" });
                    text(s.stat.caption, { x: 6.9, y: y + 2.0, w: 5.4, h: 1.2, fontSize: 18, align: "center", color: dark ? c.white : c.ink });
                } else bulletList(s.bullets, { x: 7.0, y: y + 0.1, w: 5.2, h: 3.8, color: dark ? c.white : c.ink });
                footer();
                break;
            }
            case "cards": {
                const y = head();
                const items = s.items.slice(0, 6), n = items.length || 1;
                const cols = n <= 4 ? n : 3, rows = Math.ceil(n / cols), gap = 0.25;
                const cw = (W - 2 * MX - gap * (cols - 1)) / cols, ch = (6.55 - y - gap * (rows - 1)) / rows;
                items.forEach((it, i) => {
                    const x = MX + (i % cols) * (cw + gap), yy = y + Math.floor(i / cols) * (ch + gap);
                    const hi = s.highlight === i;
                    const fg = hi ? c.white : ink, sub = hi ? c.darkMuted : muted;
                    box({ x, y: yy, w: cw, h: ch }, hi ? c.navy : card, 0.1);
                    let ty = yy + 0.35;
                    if (s.numbered) {
                        slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.35, y: ty, w: 0.6, h: 0.6, fill: { color: c.accent }, line: { color: c.accent } });
                        text(String(i + 1), { x: x + 0.35, y: ty, w: 0.6, h: 0.6, fontSize: 20, bold: true, color: c.white, align: "center", valign: "middle" });
                        ty += 0.72;
                    } else if (it.label) { text(it.label, { x: x + 0.35, y: ty, w: cw - 0.7, h: 0.5, fontSize: 24, bold: true, color: hi ? c.accent : c.muted }); ty += 0.7; }
                    if (it.value) { text(it.value, { x: x + 0.35, y: ty, w: cw - 0.7, h: 0.75, fontSize: 34, bold: true, color: c.accent }); ty += 0.85; }
                    const th = fitSize(it.title, cw - 0.7, 0.42, 21, 14, true) >= 18 ? 0.45 : 0.75; // one line if it fits
                    text(it.title, { x: x + 0.35, y: ty, w: cw - 0.7, h: th, fontSize: 21, bold: true, color: hi && !s.numbered ? c.accent : fg }); ty += th + 0.1;
                    if (it.rows.length) {
                        it.rows.forEach((r, k) => {
                            const ry = ty + k * 0.55, last = k === it.rows.length - 1 && it.rows.length > 1;
                            if (last) slide.addShape(pptx.ShapeType.rect, { x: x + 0.35, y: ry - 0.08, w: cw - 0.7, h: 0.03, fill: { color: c.accent }, line: { color: c.accent } });
                            const lw = (cw - 0.7) * 0.52;
                            text(r.label, { x: x + 0.35, y: ry, w: lw, h: 0.45, fontSize: 16, bold: last, color: fg });
                            text(r.value, { x: x + 0.35 + lw, y: ry, w: cw - 0.7 - lw, h: 0.45, fontSize: last ? 22 : 16, bold: true, color: last ? c.warm : fg, align: "right" });
                        });
                    } else text(it.body, { x: x + 0.35, y: ty, w: cw - 0.7, h: Math.max(0.5, yy + ch - ty - 0.25), fontSize: 15, color: sub });
                });
                footer();
                break;
            }
            case "steps": {
                const y = head();
                const items = s.items.slice(0, 6), n = items.length || 1, gap = 0.28;
                const bw = (W - 2 * MX - gap * (n - 1)) / n, bh = s.body ? 2.55 : 3.6;
                items.forEach((it, i) => {
                    const x = MX + i * (bw + gap), fill = i % 2 ? c.accent : c.navy;
                    box({ x, y, w: bw, h: bh }, fill, 0.12);
                    text(String(i + 1), { x, y: y + 0.25, w: bw, h: 0.75, fontSize: 40, bold: true, color: c.white, align: "center" });
                    text(it.title, { x: x + 0.15, y: y + 1.05, w: bw - 0.3, h: 0.6, fontSize: 18, bold: true, color: c.white, align: "center" });
                    text(it.body, { x: x + 0.15, y: y + 1.65, w: bw - 0.3, h: bh - 1.8, fontSize: 13, color: c.white, align: "center" });
                    if (i < n - 1) slide.addShape(pptx.ShapeType.rightArrow, { x: x + bw + 0.03, y: y + bh / 2 - 0.12, w: 0.22, h: 0.24, fill: { color: c.muted }, line: { color: c.muted } });
                });
                if (s.body) {
                    box({ x: MX, y: y + bh + 0.35, w: W - 2 * MX, h: 1.05 }, dark ? c.darkCard : c.tint, 0.15);
                    text(s.body, { x: MX + 0.4, y: y + bh + 0.5, w: W - 2 * MX - 0.8, h: 0.8, fontSize: 18, bold: true, valign: "middle", color: dark ? c.white : c.ink });
                }
                footer();
                break;
            }
            case "panels": {
                const y = head();
                const h = 6.5 - y;
                box({ x: MX, y, w: 5.85, h }, c.card, 0.1);
                text(s.subtitle || "Who", { x: MX + 0.4, y: y + 0.35, w: 5, h: 0.55, fontSize: 26, bold: true, color: c.accent });
                bulletList(s.bullets, { x: MX + 0.4, y: y + 1.05, w: 5.1, h: h - 1.3, color: c.ink });
                box({ x: MX + 6.15, y, w: 5.6, h }, c.navy, 0.1);
                text(s.body || "Where", { x: MX + 6.55, y: y + 0.35, w: 5, h: 0.55, fontSize: 26, bold: true, color: c.accent });
                s.items.slice(0, 8).forEach((chip, i) => {
                    const cx = MX + 6.55 + (i % 2) * 2.45, cy = y + 1.1 + Math.floor(i / 2) * 0.8;
                    box({ x: cx, y: cy, w: 2.25, h: 0.6 }, c.darkCard, 0.5);
                    text(chip.title, { x: cx, y: cy, w: 2.25, h: 0.6, fontSize: 15, color: c.white, align: "center", valign: "middle" });
                });
                footer();
                break;
            }
            case "bars": {
                if (s.eyebrow) text(s.eyebrow.toUpperCase(), { x: MX, y: 0.55, w: 6, h: 0.35, fontSize: 14, bold: true, color: c.accent });
                const big = s.stat?.value || s.title;
                text(big, { x: MX, y: 1.1, w: 5.6, h: 1.4, fontSize: 64, bold: true, color: c.white });
                text(s.subtitle, { x: MX, y: 2.5, w: 5.6, h: 0.9, fontSize: 30, bold: true, color: c.accent });
                text(s.body || s.stat?.caption || "", { x: MX, y: 3.4, w: 5.4, h: 1, fontSize: 18, color: c.darkMuted });
                text(s.stat ? s.title : "", { x: 6.9, y: 1.1, w: 5.6, h: 0.55, fontSize: 22, bold: true, color: c.white });
                s.items.slice(0, 6).forEach((b, i) => {
                    const y = 1.9 + i * 1.15, wBar = 5.65;
                    text(b.title, { x: 6.9, y, w: 3.6, h: 0.4, fontSize: 17, color: c.white });
                    text(b.value, { x: 9.6, y, w: 2.95, h: 0.4, fontSize: 17, bold: true, color: c.accent, align: "right" });
                    box({ x: 6.9, y: y + 0.5, w: wBar, h: 0.28 }, c.darkCard, 0.5);
                    const p = (b.percent ?? 0) / 100;
                    if (p > 0) box({ x: 6.9, y: y + 0.5, w: Math.max(0.3, wBar * p), h: 0.28 }, i % 2 ? c.warm : c.accent, 0.5);
                });
                footer();
                break;
            }
            case "closing": {
                text(s.title || spec.title, { x: 0.8, y: 1.3, w: W - 1.6, h: 1.3, fontSize: 60, bold: true, color: c.white, align: "center" });
                text(s.subtitle || spec.subtitle || "", { x: 0.8, y: 2.6, w: W - 1.6, h: 0.7, fontSize: 28, color: c.accent, align: "center" });
                text(s.bullets[0] || "", { x: 0.8, y: 3.6, w: W - 1.6, h: 0.7, fontSize: 24, bold: true, color: c.white, align: "center" });
                if (s.cta) {
                    box({ x: W / 2 - 1.8, y: 4.9, w: 3.6, h: 0.9 }, c.accent, 0.5);
                    text(s.cta, { x: W / 2 - 1.8, y: 4.9, w: 3.6, h: 0.9, fontSize: 22, bold: true, color: c.white, align: "center", valign: "middle" });
                }
                text(s.body, { x: 0.8, y: 6.45, w: W - 1.6, h: 0.45, fontSize: 13, color: c.darkMuted, align: "center" });
                break;
            }
            case "section": {
                text(s.title, { x: MX, y: 2.6, w: W - 2 * MX, h: 1.5, fontSize: 48, bold: true, color: spec.theme === "dark" ? c.navy : c.white });
                text(s.subtitle || s.bullets[0] || "", { x: MX, y: 4.1, w: W - 2 * MX, h: 0.8, fontSize: 22, color: spec.theme === "dark" ? c.navy : c.white });
                break;
            }
            case "quote": {
                text(`“${s.title}”`, { x: 1.2, y: 1.8, w: W - 2.4, h: 3, fontSize: 38, italic: true, valign: "middle" });
                text(s.bullets[0] || s.subtitle ? `— ${s.bullets[0] || s.subtitle}` : "", { x: 1.2, y: 4.9, w: W - 2.4, h: 0.6, fontSize: 18, color: c.accent });
                footer();
                break;
            }
            default: { // bullets, two_column
                const y = head();
                const two = s.layout === "two_column" && s.bullets_right.length;
                const size = Math.max(16, 24 - Math.max(0, Math.max(s.bullets.length, s.bullets_right.length) - 4) * 2);
                bulletList(s.bullets, { x: MX, y, w: two ? 5.6 : W - 2 * MX, h: 6.5 - y, fontSize: size });
                if (two) {
                    slide.addShape(pptx.ShapeType.rect, { x: 6.65, y, w: 0.03, h: 6.4 - y, fill: { color: card }, line: { color: card } });
                    bulletList(s.bullets_right, { x: 7.0, y, w: 5.5, h: 6.5 - y, fontSize: size });
                }
                footer();
            }
        }
        if (s.notes) slide.addNotes(s.notes);
        void idx;
    });
    const out = await pptx.write({ outputType: "nodebuffer" });
    return Buffer.from(out as Uint8Array);
}

// ---------- HTML preview that follows the same design ----------
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function presentationPreview(spec: PresentationSpec) {
    const c = palette(spec);
    const css = `
body { margin:0; background:#e9edf2; font-family:${JSON.stringify(spec.font)},-apple-system,"Segoe UI",sans-serif; color:#${c.ink}; }
main { max-width:1100px; margin:0 auto; padding:24px 18px 60px; } h1 { font-size:22px; margin:0 0 4px; } .k { color:#${c.muted}; font-size:12px; margin-bottom:18px; }
.s { aspect-ratio:16/9; position:relative; overflow:hidden; border-radius:10px; margin-bottom:8px; box-shadow:0 2px 10px rgba(0,0,0,.15); container-type:inline-size; background:#fff; }
.s * { box-sizing:border-box; } .in { position:absolute; inset:0; padding:5.5cqw 6cqw 7cqw; display:flex; flex-direction:column; }
.eb { color:#${c.accent}; font-weight:700; font-size:1.05cqw; letter-spacing:.06em; text-transform:uppercase; margin-bottom:.4cqw; }
.t { font-weight:700; font-size:2.9cqw; line-height:1.1; margin:0 0 2.2cqw; } .big { font-size:4.6cqw; }
.ft { position:absolute; left:6cqw; right:6cqw; bottom:2.6cqw; display:flex; justify-content:space-between; font-size:1cqw; color:#${c.muted}; } .ft b { color:#${c.accent}; }
.grid { display:grid; gap:1.9cqw; flex:1; } .card { border-radius:1.2cqw; padding:2.2cqw; background:#${c.card}; } .card.hi { background:#${c.navy}; color:#fff; }
.card h4 { margin:.4cqw 0; font-size:1.6cqw; } .card p { margin:0; font-size:1.15cqw; color:#${c.muted}; } .card.hi p { color:#${c.darkMuted}; } .card.hi h4 { color:#${c.accent}; }
.val { color:#${c.accent}; font-weight:700; font-size:2.6cqw; } .num { width:3.4cqw; height:3.4cqw; border-radius:50%; background:#${c.accent}; color:#fff; display:grid; place-items:center; font-weight:700; font-size:1.5cqw; }
.lab { font-size:1.8cqw; font-weight:700; color:#${c.muted}; } .row { display:flex; justify-content:space-between; font-size:1.2cqw; padding:.5cqw 0; } .row.last { border-top:2px solid #${c.accent}; font-weight:700; } .row.last span:last-child { color:#${c.warm}; font-size:1.7cqw; }
.dark { background:#${c.navy}; color:#fff; } .dark .ft { color:#${c.darkMuted}; } .bub { background:#${c.darkCard}; border-radius:5cqw; padding:1.6cqw 2.6cqw; width:48cqw; display:flex; gap:2cqw; font-size:1.4cqw; margin-top:1cqw; } .bub b { color:#${c.accent}; min-width:13cqw; }
.flow { display:flex; gap:1.4cqw; align-items:stretch; } .flow > div { flex:1; border-radius:1.2cqw; color:#fff; text-align:center; padding:1.6cqw 1cqw; } .flow h3 { font-size:3cqw; margin:0; } .flow h4 { font-size:1.4cqw; margin:.6cqw 0; } .flow p { font-size:1cqw; margin:0; }
.band { margin-top:2cqw; border-radius:1.4cqw; padding:1.6cqw 2.4cqw; background:#${c.tint}; font-weight:700; font-size:1.4cqw; }
.chip { background:#${c.darkCard}; border-radius:3cqw; padding:1cqw; text-align:center; font-size:1.15cqw; color:#fff; }
.bar { height:2cqw; border-radius:2cqw; background:#${c.darkCard}; margin:.6cqw 0 1.4cqw; } .bar i { display:block; height:100%; border-radius:2cqw; }
ul { margin:0; padding-left:1.4em; font-size:1.4cqw; } li { margin-bottom:.5cqw; } .notes { font-size:12px; color:#${c.muted}; margin:0 4px 16px; white-space:pre-wrap; }`;
    const ft = (s: SlideSpec) => `<div class="ft"><b>${esc(spec.brand)}</b><span>${esc(s.speaker)}</span></div>`;
    const ul = (l: string[]) => (l.length ? `<ul>${l.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : "");
    const head = (s: SlideSpec) => `${s.eyebrow ? `<div class="eb">${esc(s.eyebrow)}</div>` : ""}<div class="t">${esc(s.title)}</div>`;
    const slides = spec.slides.map((s) => {
        let html = "";
        switch (s.layout) {
            case "title":
                html = `<div class="s" style="border-left:1.3cqw solid #${c.accent}"><div class="in" style="flex-direction:row;gap:4cqw"><div style="flex:1.3;padding-top:4cqw"><div class="t" style="font-size:5cqw">${esc(s.title || spec.title)}</div><div style="color:#${c.accent};font-size:2.3cqw;margin-top:-1.4cqw">${esc(s.subtitle || spec.subtitle || "")}</div><p style="color:#${c.muted};font-size:1.4cqw">${esc(s.body)}</p><div style="display:grid;grid-template-columns:1fr 1fr;gap:1cqw">${s.items.map((p) => `<div><b style="font-size:1.3cqw">${esc(p.title)}</b><div style="font-size:1cqw;color:#${c.muted}">${esc(p.body)}</div></div>`).join("")}</div></div><div style="flex:1;background:#${c.tint};border-radius:3cqw;display:grid;place-items:center;text-align:center">${s.stat ? `<div><div class="val" style="font-size:4.6cqw">${esc(s.stat.value)}</div><div style="font-size:1.3cqw">${esc(s.stat.caption)}</div></div>` : `<div style="width:18cqw;height:18cqw;border-radius:50%;background:#${c.accent};opacity:.85"></div>`}</div></div></div>`;
                break;
            case "statement":
                html = `<div class="s dark"><div class="in"><div class="t big">${esc(s.title)}</div>${s.body ? `<p style="color:#${c.darkMuted};font-size:1.6cqw">${esc(s.body)}</p>` : ""}${s.items.map((b, i) => `<div class="bub" style="margin-left:${3 + i * 18}cqw"><b style="${i === 2 ? `color:#${c.warm}` : ""}">${esc(b.label)}</b><span>${esc(b.body)}</span></div>`).join("")}</div></div>`;
                break;
            case "stat":
                html = `<div class="s"><div class="in">${head(s)}<div style="display:flex;gap:2cqw;flex:1"><div class="card hi" style="flex:0 0 32cqw">${s.stat ? `<div class="val" style="font-size:4.3cqw">${esc(s.stat.value)}</div><p style="color:#fff;font-size:1.6cqw">${esc(s.stat.caption)}</p><p style="font-size:.9cqw;margin-top:3cqw">${esc(s.stat.source)}</p>` : ""}</div><div class="grid" style="flex:1">${s.items.map((it) => `<div class="card" style="border-left:.8cqw solid #${c.accent}"><h4 style="color:#${c.ink}">${esc(it.title)}</h4><p>${esc(it.body)}</p></div>`).join("")}</div></div>${ft(s)}</div></div>`;
                break;
            case "split":
                html = `<div class="s"><div class="in">${head(s)}<div style="display:flex;gap:3cqw;flex:1"><div style="flex:1"><div style="font-weight:700;font-size:2.4cqw">${esc(s.body)}</div><div style="font-weight:700;font-size:2cqw;color:#${c.accent};margin-top:3cqw">${esc(s.subtitle)}</div></div><div style="flex:1;background:#${c.tint};border-radius:2.6cqw;padding:3cqw;display:grid;place-items:center">${s.stat ? `<div style="text-align:center"><div class="val" style="font-size:4.6cqw">${esc(s.stat.value)}</div><div style="font-size:1.4cqw">${esc(s.stat.caption)}</div></div>` : ul(s.bullets)}</div></div>${ft(s)}</div></div>`;
                break;
            case "cards": {
                const n = s.items.length || 1, cols = n <= 4 ? n : 3;
                html = `<div class="s"><div class="in">${head(s)}<div class="grid" style="grid-template-columns:repeat(${cols},1fr)">${s.items.map((it, i) => `<div class="card${s.highlight === i ? " hi" : ""}">${s.numbered ? `<div class="num">${i + 1}</div>` : it.label ? `<div class="lab">${esc(it.label)}</div>` : ""}${it.value ? `<div class="val">${esc(it.value)}</div>` : ""}<h4>${esc(it.title)}</h4>${it.rows.length ? it.rows.map((r, k) => `<div class="row${k === it.rows.length - 1 && it.rows.length > 1 ? " last" : ""}"><span>${esc(r.label)}</span><span>${esc(r.value)}</span></div>`).join("") : `<p>${esc(it.body)}</p>`}</div>`).join("")}</div>${ft(s)}</div></div>`;
                break;
            }
            case "steps":
                html = `<div class="s"><div class="in">${head(s)}<div class="flow" style="flex:${s.body ? "0 0 22cqw" : 1}">${s.items.map((it, i) => `<div style="background:#${i % 2 ? c.accent : c.navy}"><h3>${i + 1}</h3><h4>${esc(it.title)}</h4><p>${esc(it.body)}</p></div>`).join("")}</div>${s.body ? `<div class="band">${esc(s.body)}</div>` : ""}${ft(s)}</div></div>`;
                break;
            case "panels":
                html = `<div class="s"><div class="in">${head(s)}<div style="display:flex;gap:2cqw;flex:1"><div class="card" style="flex:1"><div class="val" style="font-size:2cqw">${esc(s.subtitle || "Who")}</div>${ul(s.bullets)}</div><div class="card hi" style="flex:1"><div class="val" style="font-size:2cqw">${esc(s.body || "Where")}</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:1.2cqw;margin-top:1.4cqw">${s.items.map((x) => `<div class="chip">${esc(x.title)}</div>`).join("")}</div></div></div>${ft(s)}</div></div>`;
                break;
            case "bars":
                html = `<div class="s dark"><div class="in" style="flex-direction:row;gap:4cqw"><div style="flex:1">${s.eyebrow ? `<div class="eb">${esc(s.eyebrow)}</div>` : ""}<div style="font-weight:700;font-size:5cqw">${esc(s.stat?.value || s.title)}</div><div style="font-weight:700;font-size:2.3cqw;color:#${c.accent}">${esc(s.subtitle)}</div><p style="color:#${c.darkMuted};font-size:1.4cqw">${esc(s.body || s.stat?.caption || "")}</p></div><div style="flex:1;padding-top:2cqw">${s.stat ? `<div style="font-weight:700;font-size:1.7cqw;margin-bottom:1.6cqw">${esc(s.title)}</div>` : ""}${s.items.map((b, i) => `<div style="display:flex;justify-content:space-between;font-size:1.3cqw"><span>${esc(b.title)}</span><b style="color:#${c.accent}">${esc(b.value)}</b></div><div class="bar"><i style="width:${b.percent ?? 0}%;background:#${i % 2 ? c.warm : c.accent}"></i></div>`).join("")}</div>${ft(s)}</div></div>`;
                break;
            case "closing":
                html = `<div class="s dark"><div class="in" style="align-items:center;justify-content:center;text-align:center"><div style="font-weight:700;font-size:5cqw">${esc(s.title || spec.title)}</div><div style="color:#${c.accent};font-size:2.3cqw">${esc(s.subtitle || spec.subtitle || "")}</div><div style="font-weight:700;font-size:2cqw;margin:3cqw 0">${esc(s.bullets[0] || "")}</div>${s.cta ? `<div style="background:#${c.accent};border-radius:5cqw;padding:1.6cqw 3cqw;font-weight:700;font-size:1.8cqw">${esc(s.cta)}</div>` : ""}<div style="position:absolute;bottom:3cqw;font-size:1cqw;color:#${c.darkMuted}">${esc(s.body)}</div></div></div>`;
                break;
            case "section":
                html = `<div class="s" style="background:#${c.accent};color:#fff"><div class="in" style="justify-content:center"><div class="t big">${esc(s.title)}</div><div style="font-size:1.8cqw">${esc(s.subtitle || s.bullets[0] || "")}</div></div></div>`;
                break;
            case "quote":
                html = `<div class="s"><div class="in" style="justify-content:center"><div style="font-family:Georgia,serif;font-style:italic;font-size:3cqw">“${esc(s.title)}”</div><div style="color:#${c.accent};font-size:1.4cqw;margin-top:2cqw">${esc(s.bullets[0] || s.subtitle ? "— " + (s.bullets[0] || s.subtitle) : "")}</div>${ft(s)}</div></div>`;
                break;
            default:
                html = `<div class="s"><div class="in">${head(s)}${s.layout === "two_column" && s.bullets_right.length ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:4cqw">${ul(s.bullets)}${ul(s.bullets_right)}</div>` : ul(s.bullets)}${ft(s)}</div></div>`;
        }
        return html + (s.notes ? `<div class="notes">Speaker notes: ${esc(s.notes)}</div>` : "");
    }).join("");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(spec.title)}</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&family=Montserrat:wght@400;700&family=Inter:wght@400;700&display=swap"><style>${css}</style></head><body><main><h1>${esc(spec.title)}</h1><div class="k">Presentation · ${spec.slides.length} slides · download the .pptx for PowerPoint, Keynote, Google Slides or Canva</div>${slides}</main></body></html>`;
}
