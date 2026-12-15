// The weekly review's raw material: what happened in the last 7 days and what's coming in the
// next 7. Jarvis turns it into "done / slipped / top priorities" (one Claude call, Sundays).
import { config } from "./config.ts";
import { collegeSummary, readMemory } from "./memory.ts";
import { listActions, listApprovals } from "./approvals.ts";
import * as google from "./google.ts";
import { listRepos, repoActivity } from "./github.ts";
import { listDocuments } from "./documents.ts";
import { nowText } from "./agent.ts";

const WEEK = 7 * 86400000;
const recent = (iso: string) => Date.now() - new Date(iso).getTime() < WEEK;

export async function weeklyReview(): Promise<string> {
    const parts: string[] = [`Now: ${nowText()}`];
    const done = listActions().filter((a) => recent(a.at) && !a.undone);
    parts.push("Things Jarvis did for him this week (approved changes, emails, events, remembered facts):\n" + (done.length ? done.slice(0, 40).map((a) => `- ${a.at.slice(0, 10)}: ${a.summary}`).join("\n") : "(none)"));
    const docs = listDocuments().filter((d) => recent(d.updated));
    if (docs.length) parts.push("Documents made or updated this week:\n" + docs.slice(0, 15).map((d) => `- ${d.title}`).join("\n"));
    try {
        const { repos } = await listRepos();
        const lines: string[] = [];
        for (const r of repos.filter((r: any) => recent(r.pushed_at)).slice(0, 6)) {
            const a = await repoActivity(r.name).catch(() => null);
            const commits = (a?.recent_commits || []).filter((c: any) => c.date && recent(c.date));
            const b = a?.recent_builds?.[0];
            lines.push(`- ${r.name}: ${commits.length ? commits.map((c: any) => `“${c.message}”`).join("; ") : "pushed"}${b ? ` (latest build: ${b.conclusion || b.status})` : ""}`);
        }
        parts.push("Code this week (GitHub; up to 5 latest commits per repo):\n" + (lines.length ? lines.join("\n") : "(no pushes)"));
    } catch { parts.push("(GitHub unavailable)"); }
    if (google.googleStatus().connected) {
        try {
            const past = await google.calendarEvents(0, null, 7);
            parts.push("Calendar, last 7 days:\n" + (past.length ? past.slice(0, 40).map((e: any) => `- ${e.start}: ${e.title}`).join("\n") : "(nothing)"));
            const next = await google.calendarEvents(7, null, 0);
            parts.push("Calendar, next 7 days:\n" + (next.length ? next.slice(0, 40).map((e: any) => `- ${e.start}: ${e.title}`).join("\n") : "(nothing)"));
        } catch (e: any) { parts.push(`(Calendar unavailable: ${e.message})`); }
        try {
            const mail = await google.gmailSearch("is:unread newer_than:7d -category:promotions -category:social -category:updates -category:forums", 12);
            if (mail.length) parts.push("Still unread from this week:\n" + mail.map((m: any) => `- from ${m.from}: “${m.subject}”`).join("\n"));
        } catch { /* skip */ }
    }
    const college = collegeSummary();
    const overdue = college.timeline.filter((t: any) => t.daysLeft !== null && t.daysLeft < 0 && t.daysLeft >= -14);
    const soon = college.timeline.filter((t: any) => t.daysLeft !== null && t.daysLeft >= 0 && t.daysLeft <= 30);
    if (overdue.length) parts.push("College dates that passed in the last 2 weeks (check whether they were done; only call it slipped if the open items say it's still open):\n" + overdue.map((t: any) => `- ${t.when}: ${t.what}`).join("\n"));
    if (soon.length) parts.push("College deadlines in the next 30 days:\n" + soon.map((t: any) => `- ${t.when} (${t.approx ? "~" : ""}${t.daysLeft} days): ${t.what}`).join("\n"));
    if (college.openItems.length) parts.push("College open items:\n" + college.openItems.map((o: string) => `- ${o}`).join("\n"));
    try {
        const { listSuggestions } = await import("./proactive.ts");
        const open = listSuggestions().filter((s) => Date.now() - new Date(s.createdAt).getTime() > 86400000);
        if (open.length) parts.push("Suggestions he hasn't acted on (older than a day):\n" + open.slice(0, 10).map((s) => `- ${s.title}`).join("\n"));
    } catch { /* skip */ }
    try {
        const { frictionSummary } = await import("./self.ts");
        const f = frictionSummary(7);
        if (f.total >= 3) parts.push(`JARVIS FRICTION this week (${f.total}): ${Object.entries(f.counts).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ")}. Mention in one line that you could propose improvements to yourself (he'd approve first) if he wants.`);
    } catch { /* optional */ }
    const waiting = listApprovals().length;
    if (waiting) parts.push(`Approval cards still waiting: ${waiting}.`);
    const schedule = readMemory("schedule.md");
    if (schedule) parts.push("His weekly schedule (schedule.md):\n" + schedule.slice(0, 2000));
    void config;
    return parts.join("\n\n");
}
