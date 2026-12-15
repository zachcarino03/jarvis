// The reminder engine: every few minutes, take a cheap snapshot (college.md, schedule.md, a
// cached calendar read, the email watch), run the rules, and show anything new in JARVIS
// SUGGESTS. No Claude is used. Each nudge appears once ever (its dedupe key is remembered),
// Mac notifications are capped per hour, and from 11pm to 7am only high-urgency ones notify;
// the rest wait quietly in the panel for the morning.
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { collegeSummary, readMemory } from "../memory.ts";
import * as google from "../google.ts";
import { notify, putSystemSuggestion } from "../proactive.ts";
import { parseSchedule, runRules, type CalEvent, type Nudge, type NudgeContext } from "./rules.ts";

const STATE = () => path.join(config.dataDir, "nudges-state.json");
interface State { seen: Record<string, string>; notified: string[] }
function loadState(): State {
    try { const s = JSON.parse(fs.readFileSync(STATE(), "utf8")); return { seen: s.seen || {}, notified: s.notified || [] }; }
    catch { return { seen: {}, notified: [] }; }
}
function saveState(s: State) {
    const cutoff = Date.now() - 120 * 86400000; // forget keys after 4 months
    for (const [k, at] of Object.entries(s.seen)) if (new Date(at).getTime() < cutoff) delete s.seen[k];
    s.notified = s.notified.filter((t) => Date.now() - new Date(t).getTime() < 3600_000);
    fs.writeFileSync(STATE(), JSON.stringify(s, null, 2));
}

// Reads that hit an API are cached so a 10-minute tick doesn't hammer Google.
const cache = new Map<string, { at: number; value: any }>();
export async function cached<T>(key: string, ttlMs: number, get: () => Promise<T>): Promise<T> {
    const c = cache.get(key);
    if (c && Date.now() - c.at < ttlMs) return c.value;
    const value = await get();
    cache.set(key, { at: Date.now(), value });
    return value;
}
export const clearNudgeCache = () => cache.clear();

export function isQuiet(d: Date, start = config.quietStart, end = config.quietEnd) {
    const h = d.getHours() + d.getMinutes() / 60;
    return start > end ? h >= start || h < end : h >= start && h < end;
}

/** Should this nudge make a Mac notification right now? Pure, for tests. */
export function shouldNotify(n: Pick<Nudge, "urgency">, now: Date, sentLastHour: number, perHour = config.nudgesPerHour) {
    if (n.urgency === "low") return false;
    if (isQuiet(now)) return n.urgency === "high";
    return n.urgency === "high" || sentLastHour < perHour;
}

export async function gatherContext(now = new Date()): Promise<NudgeContext> {
    const college = collegeSummary();
    let events: CalEvent[] | null = null;
    if (google.googleStatus().connected) {
        events = await cached("calendar", 9 * 60_000, () => google.calendarEvents(2, null, 0)).catch(() => null);
    }
    const ctx: NudgeContext = { now, timeline: college.timeline, openItems: college.openItems, schedule: parseSchedule(readMemory("schedule.md") || ""), events };
    if (config.emailTracking) {
        try { Object.assign(ctx, await (await import("../mailwatch.ts")).mailContext()); }
        catch (e: any) { console.log(`Email watch failed: ${e.message}`); }
    }
    return ctx;
}

const URGENCY = { high: "now", normal: "today", low: "fyi" } as const;
let lastRun: { at: string; nudges: Nudge[]; shown: string[] } | null = null;
export const lastNudgeRun = () => lastRun;

/** One pass. Returns the nudges that were new this time. */
export async function runNudges(now = new Date(), ctx?: NudgeContext): Promise<Nudge[]> {
    const state = loadState();
    const all = runRules(ctx ?? await gatherContext(now));
    const fresh = all.filter((n) => !state.seen[n.dedupeKey] && !(n.expiresAt && new Date(n.expiresAt) <= now));
    for (const n of fresh) {
        state.seen[n.dedupeKey] = now.toISOString();
        const s = putSystemSuggestion({ key: n.dedupeKey, title: n.title, detail: n.body, action: n.suggestedAction, urgency: URGENCY[n.urgency], expiresAt: n.expiresAt || undefined, source: "nudge" });
        if (!s) continue;
        const recent = state.notified.filter((t) => now.getTime() - new Date(t).getTime() < 3600_000).length;
        if (shouldNotify(n, now, recent)) { notify(n.title, n.body); state.notified.push(now.toISOString()); }
    }
    saveState(state);
    lastRun = { at: now.toISOString(), nudges: all, shown: fresh.map((n) => n.dedupeKey) };
    return fresh;
}

export function startNudges() {
    if (!config.nudges) return;
    const tick = () => runNudges().catch((e) => console.log(`Nudges failed: ${e.message}`));
    setTimeout(tick, 30_000);
    setInterval(tick, config.nudgeMinutes * 60_000);
}
