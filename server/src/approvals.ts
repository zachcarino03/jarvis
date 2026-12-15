// Approval queue + action log. Jarvis proposes; Zach approves; every applied
// change is logged so it can be undone where that's possible.
// Two kinds of proposal:
// - write_memory: new contents for a memory file (shown as a diff; undo restores the old text)
// - google: an email draft or send, a calendar event, or a new Google Doc
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, ROOT } from "./config.ts";
import { memoryPath } from "./memory.ts";
import * as google from "./google.ts";
import { documentFile, readDocument } from "./documents.ts";

type Ev = { title: string; start: string; end: string; all_day: boolean; location: string | null; description: string | null; recurrence: string | null };
type Email = { to: string; cc: string | null; subject: string; body: string; threadId: string | null };
export type GoogleAction =
    | ({ action: "email_draft" } & Email)
    | ({ action: "email_send" } & Email)
    | ({ action: "calendar_event" } & Ev)
    | ({ action: "calendar_update"; event_id: string } & Ev)
    | { action: "calendar_delete"; event_id: string; title: string; when: string }
    | { action: "drive_doc"; name: string; html: string; documentId: string; kind?: "doc" | "sheet" | "slides" };

interface Base { id: string; summary: string; source: string; createdAt: string }
export type Approval =
    | (Base & { kind: "write_memory"; file: string; content: string; before: string | null })
    | (Base & { kind: "google"; google: GoogleAction; preview: string })
    | (Base & { kind: "mac"; routine: string; steps: any[]; preview: string })
    | (Base & { kind: "self"; slug: string; preview: string })
    | (Base & { kind: "selfop"; op: "adopt" | "push" | "restart"; slug?: string; preview: string });

export interface Action {
    id: string;
    approvalId: string;
    kind: "write_memory" | "google" | "mac" | "self" | "selfop";
    selfSlug?: string;
    summary: string;
    at: string;
    undone?: boolean;
    undoable: boolean;
    // write_memory
    file?: string;
    before?: string | null;
    after?: string;
    // google: what was created, so undo can remove it
    created?: { type: "draft" | "event" | "drive" | "event_update" | "event_delete"; id: string; link?: string; before?: any };
}

const QUEUE_FILE = () => path.join(config.dataDir, "approvals.json");
const LOG_FILE = () => path.join(config.dataDir, "actions.json");

function load<T>(file: string, fallback: T): T {
    try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return fallback; }
}
function save(file: string, data: unknown) {
    fs.writeFileSync(file + ".tmp", JSON.stringify(data, null, 2));
    fs.renameSync(file + ".tmp", file);
}

export class StaleError extends Error {}

export function listApprovals(): Approval[] {
    return load<any[]>(QUEUE_FILE(), []).map((a) => (a.kind ? a : { ...a, kind: "write_memory" }));
}
export function listActions(): Action[] {
    return load<any[]>(LOG_FILE(), []).map((a) => (a.kind ? a : { ...a, kind: "write_memory", undoable: true })).slice(-200).reverse();
}
function appendAction(a: Action) { save(LOG_FILE(), [...load<Action[]>(LOG_FILE(), []), a]); }
const newId = () => crypto.randomUUID().slice(0, 8);

function current(file: string): string | null {
    const p = memoryPath(file);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

export function proposeMemoryWrite(file: string, content: string, summary: string, source: string): Approval | null {
    memoryPath(file); // validates the path
    const before = current(file);
    if (before === content) return null; // nothing would change
    const queue = listApprovals().filter((a) => !(a.kind === "write_memory" && a.file === file)); // newest proposal per file wins
    const item: Approval = { id: newId(), kind: "write_memory", file, content, before, summary, source, createdAt: new Date().toISOString() };
    queue.push(item);
    save(QUEUE_FILE(), queue);
    return item;
}

export function proposeGoogle(g: GoogleAction, source = "advisor"): Approval {
    let summary: string, preview: string;
    if (g.action === "email_draft" || g.action === "email_send") {
        google.checkAddresses(g.to);
        if (g.cc) google.checkAddresses(g.cc);
        if (!g.subject.trim() || !g.body.trim()) throw new Error("An email needs a subject and a body.");
        summary = `${g.action === "email_send" ? "Send" : "Save a draft of"} an email to ${g.to}: “${g.subject}”`;
        preview = `To: ${g.to}${g.cc ? `\nCc: ${g.cc}` : ""}\nSubject: ${g.subject}\n\n${g.body}`;
    } else if (g.action === "calendar_delete") {
        summary = `Delete “${g.title}” from your Google Calendar`;
        preview = `${g.title}\n${g.when}\n\nThis removes the event (or the whole series, if it repeats). Undo puts it back.`;
    } else if (g.action === "calendar_event" || g.action === "calendar_update") {
        if (!/^\d{4}-\d{2}-\d{2}/.test(g.start) || !/^\d{4}-\d{2}-\d{2}/.test(g.end)) throw new Error("Event times must look like 2026-11-20T15:00 (or 2026-11-20 for all-day).");
        google.rrule(g.recurrence); // validates
        summary = g.action === "calendar_update" ? `Change “${g.title}” in your Google Calendar` : `Add “${g.title}” to your Google Calendar`;
        preview = `${g.title}\n${g.all_day ? `All day ${g.start.slice(0, 10)}${g.end.slice(0, 10) !== g.start.slice(0, 10) ? ` to ${g.end.slice(0, 10)}` : ""}` : `${g.start.replace("T", " ")} to ${g.end.replace("T", " ")} (${google.localTimeZone()})`}${g.recurrence ? `\nRepeats: ${describeRule(g.recurrence)}` : ""}${g.location ? `\nWhere: ${g.location}` : ""}${g.description ? `\n\n${g.description}` : ""}`;
    } else {
        const what = g.kind === "sheet" ? "Google Sheet" : g.kind === "slides" ? "Google Slides presentation" : "Google Doc";
        summary = `Save “${g.name}” to your Google Drive as a ${what}`;
        preview = `A new ${what} called “${g.name}”, copied from the document on your screen.`;
    }
    const item: Approval = { id: newId(), kind: "google", google: g, preview, summary, source, createdAt: new Date().toISOString() };
    save(QUEUE_FILE(), [...listApprovals(), item]);
    return item;
}

const DAYS: Record<string, string> = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };
function describeRule(r: string) {
    const f = Object.fromEntries(r.replace(/^RRULE:/i, "").split(";").map((p) => p.split("=")));
    const every = (f.INTERVAL && f.INTERVAL !== "1" ? `every ${f.INTERVAL} ` : "every ") + ({ DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" } as any)[String(f.FREQ).toUpperCase()];
    const days = f.BYDAY ? ` on ${String(f.BYDAY).split(",").map((d) => DAYS[d.toUpperCase()] || d).join(", ")}` : "";
    const until = f.UNTIL ? ` until ${String(f.UNTIL).slice(0, 4)}-${String(f.UNTIL).slice(4, 6)}-${String(f.UNTIL).slice(6, 8)}` : f.COUNT ? `, ${f.COUNT} times` : "";
    return every + days + until;
}

/**
 * Remember a fact about Zach right away (no approval card): one line appended to me.md under
 * "## Learned by Jarvis", logged in the action log so it can be undone. Only me.md works this way;
 * college, projects and ideas still go through approval cards.
 */
export function rememberFact(fact: string): Action | null {
    const line = String(fact || "").replace(/\s+/g, " ").trim().replace(/^[-*•]\s*/, "").slice(0, 300);
    if (line.length < 3) throw new Error("Nothing to remember.");
    if (/(password|passcode|pin code|api[ _-]?key|secret|token|sk-[a-z0-9]|\b\d{12,19}\b)/i.test(line)) throw new Error("That looks like a secret; Jarvis doesn't keep those in memory.");
    const before = current("me.md");
    const text = before ?? "# About me\n";
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (norm(text).includes(norm(line))) return null; // already known
    const stamp = new Date().toISOString().slice(0, 10);
    const heading = "## Learned by Jarvis";
    const after = text.includes(heading)
        ? text.replace(new RegExp(`(${heading}\\n(?:- .*\\n?)*)`), (block) => `${block.replace(/\n?$/, "\n")}- ${line} (${stamp})\n`)
        : `${text.replace(/\s*$/, "")}\n\n${heading}\n- ${line} (${stamp})\n`;
    const p = memoryPath("me.md");
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, after);
    const action: Action = { id: newId(), approvalId: "auto", kind: "write_memory", file: "me.md", before, after, summary: `Remembered: ${line}`, at: new Date().toISOString(), undoable: true };
    appendAction(action);
    return action;
}

/** Jarvis proposing a change to its own code. Approving it only creates a separate copy on a new branch. */
export async function proposeSelfChange(i: { title: string; why: string; change: string; risk?: string }, source = "advisor"): Promise<Approval> {
    const { createProposal } = await import("./self.ts");
    const p = createProposal(i);
    const preview = `${p.title}\n\nWHY: ${p.why}\n\nCHANGE: ${p.change}\n\nRISK: ${p.risk}.\n\nIF YOU APPROVE: Jarvis makes a separate copy of its own folder on a new branch (self/${p.slug}) and the coding agent works only there. Your running Jarvis isn't touched. It can't edit its safety rules, settings, scripts, memory or package files, and it can't merge, push or restart itself. It runs the type check and tests, then shows you the result. A build uses a large share of your Claude plan.`;
    const item: Approval = { id: newId(), kind: "self", slug: p.slug, summary: `Let Jarvis improve itself: ${p.title}`, preview, source, createdAt: new Date().toISOString() };
    save(QUEUE_FILE(), [...listApprovals(), item]);
    return item;
}

/** After a checked build: a card to merge it into the live Jarvis. */
export async function proposeAdopt(slug: string, source = "advisor"): Promise<Approval> {
    const { getProposal } = await import("./self.ts");
    const p = getProposal(slug);
    if (!p || p.status !== "built" || !p.review) throw new Error("That change hasn't passed its checks.");
    const preview = `${p.title}\n\nCOMMITS:\n${p.review.commits.join("\n")}\n\nCHANGED:\n${p.review.diff_stat}\n\nCHECKS: type check ${p.review.typecheck}; tests ${p.review.tests}${p.review.test_file_lines.removed ? `; ${p.review.test_file_lines.removed} test line(s) removed, so read the diff` : ""}.\n\nIF YOU APPROVE: this branch is merged into your Jarvis folder (a local commit; undo is in the action log until it's pushed). Nothing is pushed or restarted yet; those get their own cards next. Read the full change first with:  git diff ${String(p.base).slice(0, 7)}...${p.branch}`;
    const item: Approval = { id: newId(), kind: "selfop", op: "adopt", slug, summary: `Adopt the improvement “${p.title}” into your Jarvis`, preview, source, createdAt: new Date().toISOString() };
    save(QUEUE_FILE(), [...listApprovals().filter((a) => !(a.kind === "selfop" && a.op === "adopt" && a.slug === slug)), item]);
    return item;
}
/** Cards for the last steps: push to GitHub, restart Jarvis. Each one waits for its own OK. */
export async function proposeSelfFollowUps(which: ("push" | "restart")[], source = "advisor"): Promise<Approval[]> {
    const { pushPlan } = await import("./self.ts");
    const out: Approval[] = [];
    const queue = listApprovals().filter((a) => !(a.kind === "selfop" && a.op !== "adopt"));
    if (which.includes("push")) {
        const plan = await pushPlan();
        if (plan.commits.length) out.push({ id: newId(), kind: "selfop", op: "push", summary: `Push ${plan.commits.length} commit${plan.commits.length === 1 ? "" : "s"} on ${plan.branch} to GitHub`, preview: `Branch: ${plan.branch}\nRemote: ${plan.remote}\n\nWILL BE PUSHED:\n${plan.commits.join("\n")}\n\nA normal push (never forced). Once pushed, an adoption can no longer be undone from here.`, source, createdAt: new Date().toISOString() });
    }
    if (which.includes("restart")) out.push({ id: newId(), kind: "selfop", op: "restart", summary: "Restart Jarvis so it runs the new code", preview: "Jarvis first runs the type check on the code now in your folder; if it fails, it won't restart. Then it rebuilds the screen and restarts (about 20 seconds). The HUD reloads by itself. If something is wrong afterwards, the action log can undo the adoption (until it's pushed).", source, createdAt: new Date().toISOString() });
    save(QUEUE_FILE(), [...queue, ...out]);
    return out;
}

/** A routine (several Mac actions) waits for Zach's OK; the card lists every step. */
export async function proposeRoutine(name: string, source = "advisor"): Promise<Approval> {
    const { routineSteps, describeStep } = await import("./mac/index.ts");
    const { routine, steps } = routineSteps(name);
    const item: Approval = { id: newId(), kind: "mac", routine: routine.name, steps, summary: `Run your “${routine.name}” routine on the Mac`, preview: steps.map((s, i) => `${i + 1}. ${describeStep(s)}`).join("\n"), source, createdAt: new Date().toISOString() };
    save(QUEUE_FILE(), [...listApprovals().filter((a) => !(a.kind === "mac" && a.routine === routine.name)), item]);
    return item;
}

export function rejectApproval(id: string) {
    save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
}

export async function approve(id: string): Promise<Action> {
    const queue = listApprovals();
    const item = queue.find((a) => a.id === id);
    if (!item) throw new Error("That proposal is gone.");
    let action: Action;
    if (item.kind === "write_memory") {
        if (current(item.file) !== item.before) {
            throw new StaleError(`${item.file} changed since this was proposed (maybe you edited it in VS Code). Nothing was written; ask Jarvis again.`);
        }
        const p = memoryPath(item.file);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, item.content);
        action = { id: newId(), approvalId: id, kind: "write_memory", file: item.file, before: item.before, after: item.content, summary: item.summary, at: new Date().toISOString(), undoable: true };
    } else if (item.kind === "selfop") {
        save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
        const s = await import("./self.ts");
        try {
            if (item.op === "adopt") {
                const r = await s.adoptProposal(item.slug!);
                await proposeSelfFollowUps(["push", "restart"]); // the next two cards, no Claude needed
                action = { id: newId(), approvalId: id, kind: "selfop", selfSlug: item.slug, summary: `Adopted “${r.proposal.title}” into your Jarvis on ${r.branch} (a local merge; push and restart cards are next)`, at: new Date().toISOString(), undoable: true };
            } else if (item.op === "push") {
                const r = await s.pushNow();
                action = { id: newId(), approvalId: id, kind: "selfop", summary: r.pushed ? `Pushed ${r.commits.length} commit(s) on ${r.branch} to GitHub` : "Push: nothing new to push", at: new Date().toISOString(), undoable: false };
            } else {
                await s.restartNow();
                action = { id: newId(), approvalId: id, kind: "selfop", summary: "Restarted Jarvis (about 20 seconds)", at: new Date().toISOString(), undoable: false };
            }
        } catch (err) { save(QUEUE_FILE(), [...listApprovals(), item]); throw err; }
    } else if (item.kind === "self") {
        save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
        const { approveProposal } = await import("./self.ts");
        try {
            const p = await approveProposal(item.slug);
            action = { id: newId(), approvalId: id, kind: "self", selfSlug: p.slug, summary: `Approved: Jarvis may improve itself (“${p.title}”) on branch ${p.branch}, in its own copy`, at: new Date().toISOString(), undoable: true };
        } catch (err) { save(QUEUE_FILE(), [...listApprovals(), item]); throw err; }
    } else if (item.kind === "mac") {
        save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
        const { runRoutine, validate } = await import("./mac/index.ts");
        const results = await runRoutine(item.steps.map(validate)); // checked again at run time
        action = { id: newId(), approvalId: id, kind: "mac", summary: `${item.summary}: ${results.join(" ")}`.slice(0, 500), at: new Date().toISOString(), undoable: false };
    } else {
        // Take it off the queue first, so a double click can't send an email twice.
        save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
        const g = item.google;
        try {
            let created: Action["created"];
            if (g.action === "email_draft") created = { type: "draft", id: (await google.gmailDraft({ ...g, cc: g.cc ?? undefined, threadId: g.threadId ?? undefined })).draftId };
            else if (g.action === "email_send") await google.gmailSend({ ...g, cc: g.cc ?? undefined, threadId: g.threadId ?? undefined });
            else if (g.action === "calendar_event") { const r = await google.calendarAdd(g); created = { type: "event", id: r.eventId, link: r.link }; }
            else if (g.action === "calendar_update") { const r = await google.calendarUpdate(g.event_id, g); created = { type: "event_update", id: g.event_id, link: r.link, before: r.before }; }
            else if (g.action === "calendar_delete") { const before = await google.calendarGet(g.event_id); await google.calendarDelete(g.event_id); created = { type: "event_delete", id: g.event_id, before }; }
            else if (g.kind === "sheet" || g.kind === "slides") {
                const d = readDocument(g.documentId);
                if (!d) throw new Error("That document is gone.");
                const f = await documentFile(d);
                const r = await google.driveCreateConverted(g.name, f.data, f.type, g.kind === "sheet" ? "spreadsheet" : "presentation");
                created = { type: "drive", id: r.fileId, link: r.link };
            }
            else { const r = await google.driveCreateDoc(g.name, g.html); created = { type: "drive", id: r.fileId, link: r.link }; }
            action = { id: newId(), approvalId: id, kind: "google", summary: item.summary, at: new Date().toISOString(), undoable: !!created, created };
        } catch (err) {
            save(QUEUE_FILE(), [...listApprovals(), item]); // put it back so he can retry
            throw err;
        }
    }
    appendAction(action);
    save(QUEUE_FILE(), listApprovals().filter((a) => a.id !== id));
    return action;
}

export async function undo(actionId: string): Promise<Action> {
    const log = load<Action[]>(LOG_FILE(), []);
    const a = log.find((x) => x.id === actionId);
    if (!a) throw new Error("That action isn't in the log.");
    if (a.undone) throw new Error("Already undone.");
    if (a.kind === "mac") throw new Error("Mac actions can't be undone from here.");
    if (a.kind === "selfop") {
        if (!a.selfSlug) throw new Error("That can't be undone from here.");
        const { undoAdopt } = await import("./self.ts");
        await undoAdopt(a.selfSlug);
        a.undone = true; save(LOG_FILE(), log);
        return a;
    }
    if (a.kind === "self") {
        const { removeWorkspace } = await import("./self.ts");
        await removeWorkspace(a.selfSlug!);
        a.undone = true; save(LOG_FILE(), log);
        return a;
    }
    if (a.kind === "google") {
        if (!a.created) throw new Error("A sent email can't be unsent.");
        if (a.created.type === "draft") await google.gmailDeleteDraft(a.created.id);
        else if (a.created.type === "event") await google.calendarDelete(a.created.id);
        else if (a.created.type === "event_update") await google.calendarRestore(a.created.id, a.created.before);
        else if (a.created.type === "event_delete") await google.calendarRecreate(a.created.before);
        else await google.driveTrash(a.created.id);
    } else {
        if (current(a.file!) !== a.after) throw new StaleError(`${a.file} has changed since; undo it by hand to avoid losing newer edits.`);
        const p = memoryPath(a.file!);
        if (a.before === null || a.before === undefined) fs.rmSync(p);
        else fs.writeFileSync(p, a.before);
    }
    a.undone = true;
    save(LOG_FILE(), log);
    return a;
}

export const relToRoot = (p: string) => path.relative(ROOT, p);
