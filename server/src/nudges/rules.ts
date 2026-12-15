// Reminder rules. Each one is a plain function: given a snapshot of Zach's situation, it returns
// zero or more nudges. No Claude, no network, no clock of its own (the snapshot carries "now"),
// so they're cheap to run every few minutes and easy to test.

export type Urgency = "low" | "normal" | "high";
export interface Nudge {
    id: string; title: string; body: string; urgency: Urgency;
    dedupeKey: string; expiresAt: string | null; suggestedAction: string | null;
}
export interface TimelineItem { when: string; what: string; date: string | null; approx: boolean; daysLeft: number | null }
export interface CalEvent { id?: string; title: string; start: string; end?: string; allDay?: boolean; location?: string | null }
export interface ScheduleBlock { day: number; start: number; end: number; title: string } // day 0=Sun; minutes since midnight
export interface NudgeContext {
    now: Date;
    timeline: TimelineItem[];
    openItems: string[];
    schedule: ScheduleBlock[];
    events: CalEvent[] | null;             // null = calendar not connected
    watchReplies?: { key: string; label: string; from: string; subject: string; date: string }[];
    unanswered?: { key: string; label: string; to: string; subject: string; days: number }[];
}
export type Rule = (ctx: NudgeContext) => Nudge[];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const isoWeek = (d: Date) => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
    const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - y.getTime()) / 86400000 + 1) / 7)).padStart(2, "0")}`;
};
const endOfDay = (d: Date, plusDays = 0) => { const x = new Date(d); x.setDate(x.getDate() + plusDays); x.setHours(23, 59, 59, 0); return x.toISOString(); };
const clock = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const mk = (n: Omit<Nudge, "id">): Nudge => ({ id: n.dedupeKey, ...n });

// ---------- deadline countdown ----------
export const THRESHOLDS = [30, 14, 7, 3, 1, 0];
/** 30/14/7/3/1 days before, and on the day. If the Mac was off on the exact day, the next check still fires once for that step. */
export const deadlineCountdown: Rule = ({ timeline, now }) => {
    const out: Nudge[] = [];
    for (const t of timeline) {
        if (t.daysLeft === null || t.daysLeft < 0 || t.daysLeft > THRESHOLDS[0]) continue;
        const step = [...THRESHOLDS].reverse().find((x) => t.daysLeft! <= x)!;
        const unconfirmed = /unconfirmed/i.test(t.what) || /unconfirmed/i.test(t.when);
        const firm = !t.approx && !unconfirmed;
        const left = t.daysLeft === 0 ? "today" : t.daysLeft === 1 ? "tomorrow" : `in ${firm ? "" : "about "}${t.daysLeft} days`;
        const caveat = unconfirmed ? " This date is UNCONFIRMED in college.md." : t.approx ? ` The date is approximate (college.md says “${t.when}”).` : "";
        out.push(mk({
            dedupeKey: `deadline-${slug(t.what)}-${t.date}-${step}`,
            title: `${t.what.replace(/\*\*/g, "").slice(0, 80)}: ${left}`,
            body: `Due ${t.when}.${caveat}`,
            urgency: t.daysLeft <= 1 && firm ? "high" : t.daysLeft <= 7 ? "normal" : "low",
            expiresAt: endOfDay(now, Math.max(0, t.daysLeft)),
            suggestedAction: `Help me plan what's left for “${t.what.replace(/\*\*/g, "").slice(0, 100)}”`
        }));
    }
    return out;
};

// ---------- open items, once a week ----------
export const openItemsWeekly: Rule = ({ openItems, now }) => {
    if (!openItems.length) return [];
    const list = openItems.slice(0, 5).map((o) => o.replace(/\*\*/g, "")).join(" · ");
    return [mk({
        dedupeKey: `open-items-${isoWeek(now)}`,
        title: `${openItems.length} open college item${openItems.length === 1 ? "" : "s"} this week`,
        body: list.slice(0, 400),
        urgency: "low", expiresAt: endOfDay(now, 6),
        suggestedAction: "Go through my open college items with me"
    })];
};

// ---------- calendar: 30 minutes before ----------
export const calendarHeadsUp: Rule = ({ events, now }) => {
    if (!events) return [];
    const out: Nudge[] = [];
    for (const e of events) {
        if (e.allDay || !e.start.includes("T")) continue;
        const start = new Date(e.start); const mins = (start.getTime() - now.getTime()) / 60000;
        if (mins <= 0 || mins > 30) continue;
        out.push(mk({
            dedupeKey: `cal-${e.id || slug(e.title)}-${e.start}`,
            title: `${e.title} at ${clock(start)}`,
            body: `Starts in ${Math.round(mins)} minutes${e.location ? `, at ${e.location}` : ""}.`,
            urgency: "normal", expiresAt: start.toISOString(),
            suggestedAction: e.location ? `Show me ${e.location} on the map` : null
        }));
    }
    return out;
};

// ---------- clashes between the calendar and the school schedule ----------
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
function parseTime(s: string): number | null {
    const m = s.trim().toLowerCase().match(/^(\d{1,2})(?::|\.)?(\d{2})?\s*(am|pm)?$/);
    if (!m) return null;
    let h = Number(m[1]); const min = Number(m[2] || 0);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    return h > 24 || min > 59 ? null : h * 60 + min;
}
/**
 * Reads blocks from schedule.md lines like "Mon–Fri 7:30–14:30 School", "- Tuesday: 4pm-6pm Basketball"
 * or "| Wed | 08:00-15:00 | School |". Lines without a weekday and a time range are ignored.
 */
export function parseSchedule(md: string): ScheduleBlock[] {
    const out: ScheduleBlock[] = [];
    for (const raw of md.split("\n")) {
        const line = raw.replace(/\*\*/g, "").replace(/\|/g, " ").replace(/[–—]/g, "-").trim();
        const time = line.match(/(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)\s*-\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)/i);
        if (!time) continue;
        let start = parseTime(time[1]), end = parseTime(time[2]);
        if (start === null || end === null) continue;
        if (/pm/i.test(time[2]) && !/am|pm/i.test(time[1]) && start + 720 < end) start += 720; // "4-6pm"
        if (end <= start) continue;
        const lower = line.toLowerCase();
        const days = new Set<number>();
        const range = lower.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*-\s*(sun|mon|tue|wed|thu|fri|sat)[a-z]*/);
        if (range) { for (let d = DAYS.indexOf(range[1]); ; d = (d + 1) % 7) { days.add(d); if (d === DAYS.indexOf(range[2])) break; } }
        for (const m of lower.matchAll(/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|s|sday|nesday|rsday|urday)?\b/g)) days.add(DAYS.indexOf(m[1]));
        if (/\bweekdays\b/.test(lower)) [1, 2, 3, 4, 5].forEach((d) => days.add(d));
        if (!days.size) continue;
        const title = line.replace(time[0], " ").replace(/^[-*\s]+/, "")
            .replace(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b(\s*-\s*\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b)?/gi, " ")
            .replace(/\bweekdays\b/gi, " ").replace(/[:,]/g, " ").replace(/\s+/g, " ").trim() || "Schedule";
        for (const d of days) out.push({ day: d, start, end, title });
    }
    return out;
}
export const scheduleClashes: Rule = ({ events, schedule, now }) => {
    if (!events || !schedule.length) return [];
    const out: Nudge[] = [];
    const horizon = now.getTime() + 2 * 86400000;
    for (const e of events) {
        if (e.allDay || !e.start.includes("T") || !e.end) continue;
        const s = new Date(e.start), en = new Date(e.end);
        if (s.getTime() < now.getTime() || s.getTime() > horizon) continue;
        const sm = s.getHours() * 60 + s.getMinutes(), em = en.toDateString() === s.toDateString() ? en.getHours() * 60 + en.getMinutes() : 1440;
        const hit = schedule.find((b) => b.day === s.getDay() && sm < b.end && em > b.start && !e.title.toLowerCase().includes(b.title.toLowerCase().split(" ")[0]));
        if (!hit) continue;
        const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
        out.push(mk({
            dedupeKey: `clash-${e.id || slug(e.title)}-${e.start}`,
            title: `“${e.title}” clashes with ${hit.title}`,
            body: `${s.toLocaleDateString("en-US", { weekday: "long" })} ${clock(s)}, during ${hit.title} (${hm(hit.start)}–${hm(hit.end)}) per schedule.md.`,
            urgency: "normal", expiresAt: s.toISOString(),
            suggestedAction: `Help me sort out the clash between “${e.title}” and ${hit.title}`
        }));
    }
    return out;
};

// ---------- email (filled in by the email watch) ----------
export const watchedReplies: Rule = ({ watchReplies, now }) => (watchReplies || []).map((r) => mk({
    dedupeKey: r.key,
    title: `${r.label} replied: “${r.subject.slice(0, 70)}”`,
    body: `From ${r.from}, ${r.date}.`,
    urgency: "high", expiresAt: endOfDay(now, 7),
    suggestedAction: `Read me the latest ${r.label} email`
}));
export const noReplyFollowUp: Rule = ({ unanswered, now }) => (unanswered || []).map((u) => mk({
    dedupeKey: u.key,
    title: `No reply from ${u.label} in ${u.days} days`,
    body: `You emailed ${u.to} (“${u.subject.slice(0, 80)}”) ${u.days} days ago.`,
    urgency: "low", expiresAt: endOfDay(now, 3),
    suggestedAction: `Draft a polite follow-up to ${u.label}`
}));

export const RULES: Record<string, Rule> = { deadlineCountdown, openItemsWeekly, calendarHeadsUp, scheduleClashes, watchedReplies, noReplyFollowUp };
export function runRules(ctx: NudgeContext, rules: Record<string, Rule> = RULES): Nudge[] {
    const out: Nudge[] = [];
    for (const [name, rule] of Object.entries(rules)) {
        try { out.push(...rule(ctx)); } catch (e: any) { console.log(`Nudge rule ${name} failed: ${e.message}`); }
    }
    return out;
}
