// The facts behind the morning brief, worked out in plain code so the model doesn't have to.
// It used to get the whole weekly timetable and calculate "today's classes" and "free slots"
// itself, and it said "your inbox is clear" when all that had been checked was unread important
// mail from the last two days. Now every section says what was checked, says "none" only with
// that scope, and says "unavailable" for anything it couldn't read. Free slots, clashes, days
// left and who-wrote-last are computed here. No Claude is used to build this.
import { collegeSummary, readMemory } from "./memory.ts";
import { listApprovals } from "./approvals.ts";
import * as google from "./google.ts";
import { parseSchedule, type CalEvent, type ScheduleBlock } from "./nudges/rules.ts";
import { nowText } from "./agent.ts";

const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes();
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export interface Busy { start: number; end: number; label: string }

/** Gaps of at least `minLen` minutes between busy blocks, from `from` to `to` (minutes since midnight). */
export function freeSlots(busy: Busy[], from: number, to: number, minLen = 40): { start: number; end: number }[] {
    const sorted = busy.filter((b) => b.end > from && b.start < to).sort((a, b) => a.start - b.start);
    const out: { start: number; end: number }[] = [];
    let cursor = from;
    for (const b of sorted) {
        if (b.start - cursor >= minLen) out.push({ start: cursor, end: b.start });
        cursor = Math.max(cursor, b.end);
    }
    if (to - cursor >= minLen) out.push({ start: cursor, end: to });
    return out;
}

function timetableFor(blocks: ScheduleBlock[], day: number): ScheduleBlock[] {
    return blocks.filter((b) => b.day === day).sort((a, b) => a.start - b.start);
}

export interface BriefData { text: string; gaps: string[] }

/** Everything for the brief, as labelled text. */
export async function buildBrief(now = new Date()): Promise<BriefData> {
    const gaps: string[] = [];
    const replyNeeded: string[] = [];
    const out: string[] = [`NOW: ${nowText()}`];
    const today = now.getDay(), tomorrow = (today + 1) % 7;

    // ---- timetable (schedule.md) ----
    const scheduleMd = readMemory("schedule.md") || "";
    const blocks = parseSchedule(scheduleMd);
    if (!scheduleMd.trim()) { out.push("TIMETABLE: there is no schedule.md, so I don't know his classes."); gaps.push("timetable"); }
    else if (!blocks.length) { out.push(`TIMETABLE: schedule.md exists but I couldn't read class times from it. Raw text (may be out of date):\n${scheduleMd.slice(0, 1200)}`); gaps.push("timetable unreadable"); }
    else {
        const fmt = (day: number) => { const t = timetableFor(blocks, day); return t.length ? t.map((b) => `${hm(b.start)}-${hm(b.end)} ${b.title}`).join("; ") : "nothing listed"; };
        out.push(`TIMETABLE from schedule.md (it may not say which week, so say "per schedule.md"): today (${WEEKDAY[today]}): ${fmt(today)}. Tomorrow (${WEEKDAY[tomorrow]}): ${fmt(tomorrow)}.`);
    }

    // ---- calendar ----
    let events: CalEvent[] | null = null;
    if (google.googleStatus().connected) {
        try { events = await google.calendarEvents(2, null, 0); } catch (e: any) { out.push(`CALENDAR: unavailable (${e.message}).`); gaps.push("calendar"); }
    } else { out.push("CALENDAR: Google isn't connected, so I can't see his calendar."); gaps.push("calendar"); }
    const busy: Busy[] = timetableFor(blocks, today).map((b) => ({ start: b.start, end: b.end, label: b.title }));
    if (events) {
        const dayEvents = (d: Date) => events!.filter((e) => e.start && sameDay(new Date(e.start), d));
        const tomorrowDate = new Date(now); tomorrowDate.setDate(now.getDate() + 1);
        const fmtEv = (e: CalEvent) => e.allDay || !e.start.includes("T") ? `all day: ${e.title}` : `${hm(minutesOf(new Date(e.start)))}${e.end ? `-${hm(minutesOf(new Date(e.end)))}` : ""} ${e.title}${e.location ? ` @ ${e.location}` : ""}`;
        const t = dayEvents(now), tm = dayEvents(tomorrowDate);
        out.push(`CALENDAR today: ${t.length ? t.map(fmtEv).join("; ") : "no events"}. Tomorrow: ${tm.length ? tm.map(fmtEv).join("; ") : "no events"}.`);
        for (const e of t) if (!e.allDay && e.start.includes("T") && e.end) busy.push({ start: minutesOf(new Date(e.start)), end: minutesOf(new Date(e.end)), label: e.title });
    }
    // clashes (calendar event overlapping a timetable block) and free time, worked out here
    const clashes: string[] = [];
    const tt = timetableFor(blocks, today);
    for (const b of busy.filter((x) => !tt.some((t) => t.start === x.start && t.end === x.end && t.title === x.label))) {
        const hit = tt.find((t) => b.start < t.end && b.end > t.start && !b.label.toLowerCase().includes(t.title.toLowerCase().split(" ")[0]));
        if (hit) clashes.push(`${b.label} (${hm(b.start)}-${hm(b.end)}) overlaps ${hit.title} (${hm(hit.start)}-${hm(hit.end)})`);
    }
    if (clashes.length) out.push(`CLASHES today: ${clashes.join("; ")}.`);
    if (blocks.length || events) {
        const from = Math.max(minutesOf(now), 7 * 60), free = freeSlots(busy, from, 21 * 60);
        out.push(`FREE TIME left today (gaps of 40+ minutes between his timetable and calendar, 7:00-21:00): ${free.length ? free.map((f) => `${hm(f.start)}-${hm(f.end)}`).join(", ") : "none"}.`);
    }

    // ---- deadlines and open items (college.md) ----
    const college = collegeSummary();
    const soon = college.timeline.filter((t: any) => t.daysLeft !== null && t.daysLeft >= -1 && t.daysLeft <= 60);
    const dueToday = college.timeline.filter((t: any) => t.daysLeft === 0);
    out.push(`DEADLINES (college.md; "~" means the date is approximate): ${soon.length ? soon.map((t: any) => `${t.what.replace(/\*\*/g, "")}: ${t.when} (${t.approx ? "~" : ""}${t.daysLeft} days)${/unconfirmed/i.test(t.what + t.when) ? " [UNCONFIRMED]" : ""}`).join("; ") : "none dated within 60 days"}. Due today: ${dueToday.length ? dueToday.map((t: any) => t.what).join("; ") : "nothing"}. The next dated item after that is not within 60 days unless listed.`);
    if (college.openItems.length) out.push(`OPEN ITEMS (college.md): ${college.openItems.map((o: string, i: number) => `${i + 1}. ${o.replace(/\*\*/g, "")}`).join(" ")}`);

    // ---- email ----
    if (google.googleStatus().connected) {
        try {
            const mail = await google.gmailSearch("in:inbox newer_than:3d -category:promotions -category:social", 15);
            const unread = mail.filter((m: any) => m.unread);
            out.push(`EMAIL: searched the inbox for the last 3 days (read and unread, excluding only the promotions and social tabs). ${mail.length ? `Found ${mail.length}, ${unread.length} unread: ${[...unread, ...mail.filter((m: any) => !m.unread)].slice(0, 8).map((m: any) => `${m.unread ? "UNREAD " : ""}from ${m.from}, “${m.subject}”`).join("; ")}.` : "Found none. Say \"no email in the last 3 days (not counting promotions)\", not that the inbox is clear."}`);
        } catch (e: any) { out.push(`EMAIL: unavailable (${e.message}).`); gaps.push("email"); }
        try {
            const w = await import("./mailwatch.ts");
            const s: any = await w.watchStatus();
            const rows = (s.watching || []).filter((r: any) => !r.error).map((r: any) => `${r.label}: they last wrote ${r.last_from_them ? r.last_from_them.date : "never (in 60 days)"}; Zach last wrote ${r.last_from_zach ? r.last_from_zach.date : "never (in 60 days)"}; waiting on ${r.waiting_on}`);
            if (rows.length) out.push(`WATCHED CONVERSATIONS (last 60 days): ${rows.join(" | ")}.`);
            for (const r of (s.watching || []).filter((x: any) => !x.error && /Zach/.test(String(x.waiting_on)) && x.last_from_them)) {
                const days = Math.floor((Date.now() - new Date(r.last_from_them.date).getTime()) / 86400000);
                if (days <= 14) { out.push(`NEEDS A REPLY: ${r.label} wrote ${r.last_from_them.date} (${days} days ago), “${r.last_from_them.subject}”, and Zach hasn't answered since.`); replyNeeded.push(`Read and answer ${r.label}'s email “${r.last_from_them.subject}” (${days} days ago)`); }
            }
        } catch { /* watch is optional */ }
    } else { out.push("EMAIL: Gmail isn't connected, so I can't see his email."); gaps.push("email"); }

    // ---- builds and sites, and what's waiting ----
    try {
        const { listSuggestions } = await import("./proactive.ts");
        const open = listSuggestions();
        const broken = open.filter((s) => s.key.startsWith("health-"));
        out.push(`BUILDS AND SITES: ${broken.length ? broken.map((s) => s.title).join("; ") : "no failed builds or down sites flagged in the last check"} (checked on a timer, not live).`);
        const others = open.filter((s) => !s.key.startsWith("health-") && s.source !== "timer").slice(0, 6);
        if (others.length) out.push(`ALREADY ON HIS SUGGESTS PANEL: ${others.map((s) => s.title).join("; ")}.`);
    } catch { /* optional */ }
    const waiting = listApprovals();
    out.push(`WAITING FOR HIS APPROVAL: ${waiting.length ? waiting.map((a) => a.summary).join("; ") : "nothing"}.`);

    // ---- computed candidates for what to do, so the model picks instead of inventing ----
    const next: string[] = [...replyNeeded];
    const free = freeSlots(busy, Math.max(minutesOf(now), 7 * 60), 21 * 60);
    const nearest = college.timeline.filter((t: any) => t.daysLeft !== null && t.daysLeft >= 0).sort((a: any, b: any) => a.daysLeft - b.daysLeft)[0];
    if (nearest && free[0]) next.push(`Use the free slot ${hm(free[0].start)}-${hm(free[0].end)} on: ${String(nearest.what).replace(/\*\*/g, "")} (due ${nearest.when}, ${nearest.approx ? "~" : ""}${nearest.daysLeft} days)`);
    if (clashes.length) next.push(`Sort out the clash: ${clashes[0]}`);
    for (const o of college.openItems.slice(0, 3)) next.push(`Open item: ${o.replace(/\*\*/g, "")}`);
    if (waiting.length) next.push(`Approve or reject the ${waiting.length} card${waiting.length === 1 ? "" : "s"} waiting`);
    out.push(`CANDIDATE NEXT STEPS (computed; choose the best 3 and don't add others): ${next.length ? next.map((n, i) => `${i + 1}) ${n}`).join(" ") : "none"}.`);
    try {
        const { recurringTopics, describePatterns } = await import("./patterns.ts");
        const p = recurringTopics();
        if (p.length) out.push(`RECURRING TOPICS (words he has kept coming back to in the last 7 days; mention at most one, once, and offer a plan): ${describePatterns(p)}.`);
    } catch { /* optional */ }
    if (gaps.length) out.push(`COULD NOT CHECK: ${gaps.join(", ")}. Say so instead of guessing.`);
    return { text: out.join("\n"), gaps };
}

// ---------- checking the reply against the data ----------
const TIME = /\b(\d{1,2}):(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/gi;
function minutesIn(text: string): Set<number> {
    const set = new Set<number>();
    for (const m of text.matchAll(TIME)) {
        let h = Number(m[1]); const min = Number(m[2]);
        if (h > 24 || min > 59) continue;
        const ap = (m[3] || "").toLowerCase().replace(/\./g, "");
        if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0;
        set.add(h * 60 + min); if (!ap && h < 12) set.add((h + 12) * 60 + min); // "5:00" could be 5 or 17
    }
    return set;
}
/** Clock times in the reply that don't appear anywhere in the data it was given. */
export function ungroundedTimes(reply: string, data: string): string[] {
    const known = minutesIn(data), bad: string[] = [];
    for (const m of reply.matchAll(TIME)) {
        const one = minutesIn(m[0]);
        if (![...one].some((x) => known.has(x))) bad.push(m[0].trim());
    }
    return [...new Set(bad)];
}

let lastBrief: { text: string; at: number } | null = null;
export const rememberBrief = (text: string) => { lastBrief = { text, at: Date.now() }; };
/** If a brief was just built and the reply quotes times that aren't in it, say which. */
export function checkReplyAgainstBrief(reply: string): string[] {
    if (!lastBrief || Date.now() - lastBrief.at > 3 * 60_000) return [];
    return ungroundedTimes(reply, lastBrief.text);
}
