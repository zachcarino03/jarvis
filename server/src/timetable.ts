// "What class is next?" answered straight from schedule.md and the clock, without Claude.
// schedule.md lists times under "## Monday" style headings and writes afternoon times without
// am/pm ("12:40–2:10"), so the text is normalised first and then read by the shared parseSchedule.
import { parseSchedule, type ScheduleBlock } from "./nudges/rules.ts";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_RE = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i;
const RANGE_RE = /(\d{1,2})([:.]\d{2})?(\s*(?:am|pm))?\s*[-–—]\s*(\d{1,2})([:.]\d{2})?(\s*(?:am|pm))?/i;

/** Questions this handles (already lower-cased, punctuation stripped). */
export const TIMETABLE_Q = /^(?:(?:what|when)(?:'?s| is) (?:my |the )?next (?:class|lesson|period)|next (?:class|lesson|period)|what (?:class|lesson) (?:do i have |is )?next|what do i have (?:now|right now|next)|what (?:class|lesson) (?:do i have|am i in|is it|is this) ?(?:now|right now)?|what(?:'?s| is) my (?:current|class) (?:class|now|right now)|what period is it(?: now)?)$/;

/** schedule.md → blocks, understanding day headings and school-day afternoon times. */
export function parseTimetable(md: string): ScheduleBlock[] {
    let day: string | null = null;
    const lines = md.split("\n").map((raw) => {
        const heading = raw.match(/^#{1,6}\s*(.*)$/);
        if (heading) { const d = heading[1].match(DAY_RE); day = d ? DAY_NAMES.find((n) => n.toLowerCase().startsWith(d[1].toLowerCase()))! : null; return raw; }
        const r = raw.match(RANGE_RE);
        if (!r) return raw;
        // A school timetable: a bare 1–7 o'clock is afternoon.
        const pm = (h: string, ap?: string) => ap || (Number(h) >= 1 && Number(h) <= 7 ? "pm" : "");
        const range = `${r[1]}${r[2] || ""}${pm(r[1], r[3])}-${r[4]}${r[5] || ""}${pm(r[4], r[6])}`;
        let line = raw.replace(r[0], range);
        if (day && !DAY_RE.test(line.replace(r[0], ""))) line = line.replace(/^(\s*[-*]?\s*)/, `$1${day} `);
        return line;
    });
    return parseSchedule(lines.join("\n"));
}

/** Periods the sheet lists for a weekday without a time ("2nd period: Study Hall (time not printed)"). */
export function untimedPeriods(md: string, day: number): string[] {
    let cur: number | null = null; const out: string[] = [];
    for (const raw of md.split("\n")) {
        const h = raw.match(/^#{1,6}\s*(.*)$/);
        if (h) { const d = h[1].match(DAY_RE); cur = d ? DAY_NAMES.findIndex((n) => n.toLowerCase().startsWith(d[1].toLowerCase())) : null; continue; }
        if (cur === day && /time not printed/i.test(raw)) out.push(raw.replace(/^[-*\s]+/, "").replace(/\s*\(time not printed\)/i, "").replace(/\*+/g, "").trim());
    }
    return out;
}

const hm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; return `${h % 12 || 12}:${String(mm).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; };
const isFree = (b: ScheduleBlock) => /\bfree\b/i.test(b.title);
const isBreak = (b: ScheduleBlock) => isFree(b) || /\b(lunch|break|dismissal)\b/i.test(b.title);
const label = (b: ScheduleBlock) => {
    const t = b.title.replace(/[*()_]/g, "").replace(/\s+/g, " ").trim();
    const f = t.match(/^free\s+(.*)$/i);
    return f ? `a free slot (${f[1]})` : t;
};

/** A reply about the current and next class, or null if schedule.md can't be read. */
export function timetableAnswer(md: string, now: Date): string | null {
    const blocks = parseTimetable(md);
    if (!blocks.length) return null;
    const day = now.getDay(), mins = now.getHours() * 60 + now.getMinutes();
    const today = blocks.filter((b) => b.day === day).sort((a, b) => a.start - b.start);
    const cur = today.find((b) => b.start <= mins && mins < b.end);
    const parts = [`It's ${hm(mins)} on ${DAY_NAMES[day]}.`];
    if (cur) parts.push(`Right now: ${label(cur)}, until ${hm(cur.end)}.`);
    else if (today.length) parts.push("Nothing on the timetable right now.");
    else parts.push("No classes today.");
    let next = today.find((b) => b.start >= (cur ? cur.end : mins) && !isBreak(b) && b !== cur);
    if (next) parts.push(`Next class: ${label(next)} at ${hm(next.start)}–${hm(next.end)}.`);
    else {
        for (let i = 1; i <= 7 && !next; i++) {
            const d = (day + i) % 7;
            next = blocks.filter((b) => b.day === d && !isBreak(b)).sort((a, b) => a.start - b.start)[0];
            if (next) parts.push(`${today.length ? "No more classes today. " : ""}Next: ${label(next)}, ${i === 1 ? "tomorrow" : DAY_NAMES[d]} at ${hm(next.start)}.`);
        }
        if (!next) return null;
    }
    const untimed = untimedPeriods(md, day);
    if (untimed.length) parts.push(`Heads up: ${untimed.join("; ")} ${untimed.length > 1 ? "have" : "has"} no printed time.`);
    return parts.join(" ") + " (per schedule.md)";
}
