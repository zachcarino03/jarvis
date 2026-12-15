// Questions with a fixed, factual answer are answered here, instantly, without calling Claude
// (so they use none of the plan's limit): the time and date, the next college deadline, what's on
// the calendar today or tomorrow, the current and next class (schedule.md), what's in Downloads or was downloaded recently, and showing a
// place on the map. Anything less clear-cut goes to Claude as usual.
import { collegeSummary, readMemory } from "./memory.ts";
import { TIMETABLE_Q, timetableAnswer } from "./timetable.ts";
import * as google from "./google.ts";
import * as files from "./files.ts";
import type { JarvisEvent } from "./agent.ts";

type Emit = (e: JarvisEvent) => void;
const clean = (t: string) => t.toLowerCase().replace(/[?!.,]+/g, " ").replace(/\b(hey |ok |okay )?jarvis\b/g, " ").replace(/\b(please|sir|thanks|thank you|real quick|quickly)\b/g, " ").replace(/\s+/g, " ").trim();

function timeOf(iso: string) {
    if (!iso.includes("T")) return "all day";
    return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** A reply if this is a quick factual question, otherwise null (ask Claude). */
export async function quickAnswer(text: string, emit: Emit): Promise<string | null> {
    if (text.length > 80) return null;
    const t = clean(text);
    const now = new Date();

    if (/^(what('?s| is) the time|what time is it|time|what time is it now|tell me the time)$/.test(t)) {
        return `It's ${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}, sir.`;
    }
    if (/^(what('?s| is) (the |today'?s )?date|what day is (it|today)|what('?s| is) today|what date is it)$/.test(t)) {
        return `It's ${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, sir.`;
    }
    if (/^(what('?s| is) (due )?next|what('?s| is) my next deadline|next deadline|when('?s| is) my next deadline)$/.test(t)) {
        const next = collegeSummary().timeline.find((x: any) => x.daysLeft !== null && x.daysLeft >= 0);
        if (!next) return null;
        return `Next up: ${next.what}, ${next.when}${next.daysLeft === 0 ? ", which is today" : `, in ${next.approx ? "about " : ""}${next.daysLeft} days`}, sir.`;
    }
    if (TIMETABLE_Q.test(t)) {
        const r = timetableAnswer(readMemory("schedule.md") || "", now);
        if (r) return r;
    }
    const cal = t.match(/^(what('?s| is) on my calendar|what do i have|what('?s| is) my schedule|anything on|what('?s| is) on) (today|tomorrow)$/);
    if (cal && google.googleStatus().connected) {
        const tomorrow = cal[4] === "tomorrow";
        const evs = (await google.calendarEvents(tomorrow ? 1 : 0, null, 0)).filter((e: any) => {
            const d = new Date(e.start); const day = new Date(); day.setDate(day.getDate() + (tomorrow ? 1 : 0));
            return d.toDateString() === day.toDateString();
        });
        if (!evs.length) return `Nothing on your calendar ${tomorrow ? "tomorrow" : "today"}, sir.`;
        const list = evs.slice(0, 6).map((e: any) => `${timeOf(e.start)} ${e.title}`).join("; ");
        return `${tomorrow ? "Tomorrow" : "Today"} you have ${evs.length} thing${evs.length === 1 ? "" : "s"}: ${list}.`;
    }
    if (/^(what('?s| is) in my downloads( folder)?|show (me )?my downloads|list my downloads)$/.test(t)) {
        const items = files.listFolder("~/Downloads").items.slice(0, 5);
        if (!items.length) return "Your Downloads folder is empty, sir.";
        return `Newest in Downloads: ${items.map((i: any) => i.name.replace(/\/$/, "")).join(", ")}.`;
    }
    const dl = t.match(/^what did i (download|save) (today|yesterday|this week)$/);
    if (dl) {
        const days = dl[2] === "this week" ? 7 : dl[2] === "yesterday" ? 2 : 1;
        const r = (await files.recentFiles(days)).results.filter((x: any) => x.path.startsWith("~/Downloads/")).slice(0, 6);
        if (!r.length) return `Nothing new in Downloads ${dl[2]}, sir.`;
        return `From ${dl[2]}: ${r.map((x: any) => x.path.replace("~/Downloads/", "")).join(", ")}.`;
    }
    if (/\b(usage|limit|limits)\b/.test(t) && /^(how much|what('?s| is)|check|show|how('?s| is)|am i|did i|are you|have i)\b/.test(t) && t.length < 70) {
        const { usageSentence } = await import("./usage.ts");
        return usageSentence();
    }
    const find = t.match(/^(?:search|look through|check) (?:my )?(?:notes|memory) for (.{2,60})$/) || t.match(/^find (.{2,60}) in my (?:notes|memory)$/);
    if (find) {
        const { searchMemory } = await import("./search/index.ts");
        const r = searchMemory(find[1], 3);
        if (!r.results.length) return `I couldn't find “${find[1]}” in your notes, sir.`;
        return `Found ${r.results.length}: ` + r.results.map((h) => `${h.source} (${h.date}): ${h.snippet.replace(/[«»]/g, "")}`).join(" · ");
    }
    const mac = await macQuick(t, emit);
    if (mac) return mac;
    const map = t.match(/^(?:show me |where is |where's |find )?(.{2,60}?) on (?:the |a )?map$/) || t.match(/^(?:show me )?directions (?:to|for) (.{2,60})$/);
    if (map) {
        const q = map[1].trim();
        const e = encodeURIComponent;
        emit({ type: "map", title: q, embed: `https://maps.google.com/maps?q=${e(q)}&output=embed`, open: `https://www.google.com/maps/search/?api=1&query=${e(q)}` });
        return `Here's ${q} on the map, sir.`;
    }
    return null;
}

/** Plain Mac commands ("open vs code", "25 minute timer", "pause the music") run without Claude. */
async function macQuick(t: string, emit: Emit): Promise<string | null> {
    const { config } = await import("./config.ts");
    if (!config.macActions) return null;
    const m = await import("./mac/index.ts");
    const go = async (a: any) => { try { return await m.runMacAction(a, "quick"); } catch (e: any) { return `${e.message}`; } };
    let x: RegExpMatchArray | null;
    t = t.replace(/^(can you|could you|yo|bro|go ahead and|i want you to)\s+/, "").replace(/\s+(for me|now|real quick)$/, "");
    // routines need a card
    if ((x = t.match(/^(?:start|run|begin|do) (?:my |the )?(.{2,30}?)(?: routine| session)$/))) {
        if (!m.findRoutine(x[1]) && !m.findRoutine(`${x[1]} session`)) return null;
        const { proposeRoutine } = await import("./approvals.ts");
        const item = await proposeRoutine(m.findRoutine(x[1]) ? x[1] : `${x[1]} session`, "quick");
        emit({ type: "approval", id: item.id, summary: item.summary });
        return `Your ${(item as any).routine} routine is ready to go, sir; approve the card and I'll start it.`;
    }
    // timers and reminders
    if ((x = t.match(/^(?:set |start )?(?:a |an )?(\d{1,4}) ?(?:-| )?(min(?:ute)?s?|hours?|hrs?) timer(?: for (.{1,60}))?$/) || t.match(/^(?:set |start )?(?:a )?timer (?:for )?(\d{1,4}) ?(min(?:ute)?s?|hours?|hrs?)(?: for (.{1,60}))?$/))) {
        const minutes = Number(x[1]) * (/^h/.test(x[2]) ? 60 : 1);
        return go({ action: "set_timer", minutes, label: x[3] ? x[3].replace(/^(my|the) /, "") : undefined });
    }
    if ((x = t.match(/^remind me in (\d{1,4}) ?(min(?:ute)?s?|hours?|hrs?) (?:to |about |that )?(.{2,80})$/))) {
        return go({ action: "set_timer", minutes: Number(x[1]) * (/^h/.test(x[2]) ? 60 : 1), label: x[3] });
    }
    if ((x = t.match(/^remind me at (\d{1,2}(?::\d{2})? ?(?:am|pm)?) (?:to |about |that )?(.{2,80})$/))) {
        return go({ action: "set_reminder", at: x[1].replace(/\s+/g, ""), label: x[2] });
    }
    if (/^(cancel|stop|delete) (the |my )?(timer|reminder)$/.test(t)) return go({ action: "cancel_timer" });
    if (/^(what timers|any timers|how (long|much time) (is )?left( on (the|my) timer)?|list (my )?timers)/.test(t)) return go({ action: "list_timers" });
    // music
    if (/^(pause|stop)( (the )?(music|song|spotify))?$/.test(t)) return go({ action: "spotify", command: "pause" });
    if (/^(resume|unpause|play)( (the )?(music|spotify))?$|^play music$/.test(t)) return go({ action: "spotify", command: "play" });
    if (/^(next|skip)( (song|track|this( song)?))?$/.test(t)) return go({ action: "spotify", command: "next" });
    if (/^(previous|last|go back)( (song|track))?$/.test(t)) return go({ action: "spotify", command: "previous" });
    if ((x = t.match(/^(?:set )?(?:the )?(?:spotify |music )?volume (?:to )?(\d{1,3})(?:%| percent)?$/))) return go({ action: "spotify", command: "volume", level: Number(x[1]) });
    if ((x = t.match(/^play (.{2,80}) on spotify$/))) return go({ action: "spotify", command: "search", query: x[1] });
    if ((x = t.match(/^(?:play|search|look up|find) (.{2,80}) on youtube$/) || t.match(/^search youtube for (.{2,80})$/))) {
        if (/\b(something|anything|random|you think|i'?d like|i like|for me)\b/.test(x[1])) return null; // Jarvis picks: needs Claude
        return go({ action: "youtube", query: x[1] });
    }
    // opening things
    if ((x = t.match(/^open (?:up )?(?:the )?(.{2,40}?) (?:project )?in (?:vs ?code|visual studio code)$/))) {
        const { listProjectFolders } = await import("./projects.ts");
        const want = x[1].replace(/[^a-z0-9]/g, "");
        const folder = listProjectFolders().find((f) => f.toLowerCase().replace(/[^a-z0-9]/g, "") === want);
        if (folder) return go({ action: "open_project", folder });
        return null;
    }
    if ((x = t.match(/^(?:open|launch|start|pull up) (?:up )?(?:the )?(.{2,40}?)(?: app)?$/)) && m.findApp(x[1])) return go({ action: "open_app", app: x[1] });
    return null;
}
