import { useCallback, useEffect, useRef, useState } from "react";
import Orb, { type Mode } from "./components/Orb";
import { deleteJson, getJson, postJson, stream, type JarvisEvent } from "./lib/api";
import { listenOnce, onSpeechBlocked, onVoiceSlow, sentences, speak, startSpeech, stopSpeaking, unlockSpeech, type SpeechStream } from "./lib/voice";
import { startWake, type WakeHandle } from "./lib/wake";
import { readFile, type Attachment } from "./lib/files";

type Step = { id: string; text: string; state: "run" | "done" | "fail" | "wait"; at: string };
type Approval =
    | { kind: "write_memory"; id: string; file: string; content: string; before: string | null; summary: string; source: string }
    | { kind: "google"; id: string; summary: string; source: string; preview: string; google: { action: string } }
    | { kind: "mac"; id: string; summary: string; source: string; preview: string }
    | { kind: "self"; id: string; slug: string; summary: string; source: string; preview: string }
    | { kind: "selfop"; id: string; op: "adopt" | "push" | "restart"; slug?: string; summary: string; source: string; preview: string };
type Gate = { id: string; project: string; title: string; detail: string; reason: string };
type DocMeta = { id: string; title: string; format: "markdown" | "html" | "xlsx" | "pptx"; updated: string; versions: number };
type Suggestion = { id: string; title: string; detail: string; action: string | null; urgency: "now" | "today" | "fyi"; createdAt: string };
type Action = { id: string; summary: string; at: string; undone?: boolean; undoable?: boolean };
type Status = { ai: boolean; model: string; github: string; projectsFound: number; memoryFiles: number; lastScan: string | null; pendingApprovals: number; google?: { configured: boolean; connected: boolean; email: string | null } };
type College = { target: string | null; timeline: { when: string; what: string; date: string | null; approx: boolean; daysLeft: number | null }[]; openItems: string[]; hasFile: boolean };
type Project = { name: string; stack: string[]; lastCommit: { date: string; message: string } | null; remote?: string | null };
type Line = { t: string; text: string; kind: string };

const hhmmss = (d = new Date()) => d.toTimeString().slice(0, 8);
const CONVERSATION = "main";

function MiniClock() {
    const [now, setNow] = useState(new Date());
    useEffect(() => { const i = setInterval(() => setNow(new Date()), 10_000); return () => clearInterval(i); }, []);
    return <span className="mclock">{now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>;
}

function Clock() {
    const [now, setNow] = useState(new Date());
    // The hundredths tick at 10 per second (it was 21), and once a second when the window is hidden.
    useEffect(() => { const i = setInterval(() => { if (!document.hidden) setNow(new Date()); }, 100); return () => clearInterval(i); }, []);
    const h = now.getHours() % 12 || 12, p = (n: number) => String(n).padStart(2, "0");
    return (
        <div className="panel clockp on">
            <div className="clock"><span className="hms">{p(h)}:{p(now.getMinutes())}:{p(now.getSeconds())}</span><span className="cs">.{p(Math.floor(now.getMilliseconds() / 10))}</span><span className="ap">{now.getHours() >= 12 ? "PM" : "AM"}</span></div>
            <div className="dateline">{now.toLocaleDateString("en-US", { weekday: "short", day: "2-digit", month: "short", year: "numeric" }).toUpperCase()}</div>
        </div>
    );
}

// Small line diff so approval cards show exactly what changes.
function diffLines(before: string | null, after: string) {
    const a = (before ?? "").split("\n"), b = after.split("\n");
    if (a.length * b.length > 400_000) return b.map((t) => ({ t, k: "add" as const }));
    const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out: { t: string; k: "same" | "add" | "del" }[] = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { out.push({ t: a[i], k: "same" }); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: a[i++], k: "del" });
        else out.push({ t: b[j++], k: "add" });
    }
    while (i < a.length) out.push({ t: a[i++], k: "del" });
    while (j < b.length) out.push({ t: b[j++], k: "add" });
    return out;
}

// A live request from the Builder: it's paused until Zach answers.
function GateCard({ g, onAnswer }: { g: Gate; onAnswer: (ok: boolean) => void }) {
    return (
        <div className="prop gate">
            <p className="say">{g.project === "the browser" ? "In the browser, I want to:" : `In ${g.project}, I want to run:`}</p>
            <pre className="diff">{g.title}</pre>
            <p className="bal">{g.reason}{g.detail ? ` · ${g.detail}` : ""}</p>
            <div className="acts">
                <button type="button" className="btn sm no" onClick={() => onAnswer(false)}>DENY</button>
                <button type="button" className="btn sm ok" onClick={() => onAnswer(true)}>ALLOW</button>
            </div>
        </div>
    );
}

// Email / calendar / Google Doc proposal: shows exactly what will be sent or created.
function GoogleCard({ a, onApprove, onReject }: { a: Extract<Approval, { kind: "google" | "mac" | "self" | "selfop" }>; onApprove: () => void; onReject: () => void }) {
    const sending = a.kind === "google" && a.google.action === "email_send";
    return (
        <div className={`prop${sending ? " gate" : ""}`}>
            <p className="say">I will {a.summary.charAt(0).toLowerCase() + a.summary.slice(1)}</p>
            <pre className="diff gpreview">{a.preview}</pre>
            {sending && <p className="bal">Sent emails can't be unsent.</p>}
            <div className="acts">
                <button type="button" className="btn sm no" onClick={onReject}>REJECT</button>
                <button type="button" className="btn sm ok" onClick={onApprove}>{sending ? "SEND" : a.kind === "selfop" ? ({ adopt: "ADOPT", push: "PUSH", restart: "RESTART" } as const)[a.op] : "APPROVE"}</button>
            </div>
        </div>
    );
}

/** Search notes, documents, project READMEs and past chats. Local; uses no Claude. */
function Recall() {
    const [q, setQ] = useState("");
    const [hits, setHits] = useState<{ source: string; title: string; date: string; snippet: string }[] | null>(null);
    const [note, setNote] = useState("");
    const go = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!q.trim()) return;
        try { const r = await getJson<any>(`/api/search?q=${encodeURIComponent(q)}`); setHits(r.results || []); setNote(r.note || ""); }
        catch (err: any) { setHits([]); setNote(err.message); }
    };
    return (
        <section className="panel on recallp" data-m="projects" style={hits?.length ? { flex: "1 1 160px" } : { flex: "0 0 auto" }}>
            <div className="ptitle"><span>// RECALL</span><b>LOCAL · NO CLAUDE</b></div>
            <form className="recall" onSubmit={go}>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes, docs, past chats…" aria-label="Search your notes" />
                <button className="btn sm" type="submit">FIND</button>
            </form>
            {hits && <div className="plist">
                {hits.map((h, i) => (
                    <div className="pitem" key={i}><b>{h.title} <span>· {h.source} · {h.date}</span></b><span>{h.snippet.split(/«|»/).map((part, j) => j % 2 ? <mark key={j}>{part}</mark> : part)}</span></div>
                ))}
                {!hits.length && <div className="empty">{note || "Nothing found."}</div>}
            </div>}
        </section>
    );
}

function ApprovalCard({ a, onApprove, onReject }: { a: Approval; onApprove: () => void; onReject: () => void }) {
    const [open, setOpen] = useState(false);
    if (a.kind === "google" || a.kind === "mac" || a.kind === "self" || a.kind === "selfop") return <GoogleCard a={a} onApprove={onApprove} onReject={onReject} />;
    const d = diffLines(a.before, a.content);
    const changed = d.filter((x) => x.k !== "same").length;
    return (
        <div className="prop">
            <p className="say">I will {a.before === null ? "create" : "update"} memory/{a.file} — {a.summary}</p>
            <p className="bal">{changed} line{changed === 1 ? "" : "s"} change · from {a.source === "scan" ? "the project scan" : "our chat"} · <button className="btn sm" type="button" onClick={() => setOpen(!open)}>{open ? "HIDE" : "PREVIEW"}</button></p>
            {open && (
                <pre className="diff">{d.filter((x, i) => x.k !== "same" || d.slice(Math.max(0, i - 1), i + 2).some((y) => y.k !== "same")).map((x, i) => (
                    <div key={i} className={x.k === "add" ? "add" : x.k === "del" ? "del" : ""}>{x.k === "add" ? "+ " : x.k === "del" ? "- " : "  "}{x.t}</div>
                ))}</pre>
            )}
            <div className="acts">
                <button type="button" className="btn sm no" onClick={onReject}>REJECT</button>
                <button type="button" className="btn sm ok" onClick={onApprove}>APPROVE</button>
            </div>
        </div>
    );
}

export default function App() {
    const [mode, setMode] = useState<Mode>("IDLE");
    const [reply, setReply] = useState("");
    const [steps, setSteps] = useState<Step[]>([]);
    const [opsTitle, setOpsTitle] = useState("");
    const [sources, setSources] = useState<{ title: string; url: string }[]>([]);
    const [tele, setTele] = useState<Line[]>([]);
    const [status, setStatus] = useState<Status | null>(null);
    const [college, setCollege] = useState<College | null>(null);
    const [projects, setProjects] = useState<Project[]>([]);
    const [approvals, setApprovals] = useState<Approval[]>([]);
    const [actions, setActions] = useState<Action[]>([]);
    const [gates, setGates] = useState<Gate[]>([]);
    const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
    const seenSuggestions = useRef<Set<string> | null>(null);
    const [checking, setChecking] = useState(false);
    const [map, setMap] = useState<{ title: string; embed: string; open: string } | null>(null);
    const [links, setLinks] = useState<{ url: string; label: string }[]>([]);
    const [doc, setDoc] = useState<{ id: string; title: string; v: number } | null>(null);
    const [docList, setDocList] = useState<DocMeta[] | null>(null);
    const [files, setFiles] = useState<Attachment[]>([]);
    const [voiceLabel, setVoiceLabel] = useState("");
    // Phone layout: which panel tab is showing, and whether the ☰ menu is open.
    const [mTab, setMTab] = useState<"approvals" | "suggest" | "college" | "projects" | "log" | "feed">("approvals");
    const [menuOpen, setMenuOpen] = useState(false);
    const [dragging, setDragging] = useState(false);
    const filesRef = useRef<Attachment[]>([]);
    filesRef.current = files;
    const fileInput = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [autoSend, setAutoSend] = useState(() => localStorage.getItem("zj_autosend") !== "off");
    const [wakeOn, setWakeOn] = useState(false);
    const [pending, setPending] = useState(false);
    const [voiceBlocked, setVoiceBlocked] = useState(false);
    const cmd = useRef<HTMLTextAreaElement>(null);
    const wake = useRef<WakeHandle | null>(null);
    // Desktop: tell the CSS how big the floating button/clock block and the title row are.
    useEffect(() => {
        const hud = document.getElementById("hud"); if (!hud) return;
        const measure = () => {
            const hr = hud.querySelector(".hr") as HTMLElement | null, hdr = hud.querySelector(".hdr") as HTMLElement | null;
            if (!hr || !hdr) return;
            hud.style.setProperty("--hrw", `${Math.ceil(hr.getBoundingClientRect().width)}px`);
            hud.style.setProperty("--hrh", `${Math.ceil(hr.getBoundingClientRect().height)}px`);
            hud.style.setProperty("--hdrh", `${Math.ceil(hdr.getBoundingClientRect().height)}px`);
        };
        measure();
        const ro = new ResizeObserver(measure);
        hud.querySelectorAll(".hr, .hl").forEach((el) => ro.observe(el));
        window.addEventListener("resize", measure);
        return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
    }, []);
    const wakeHintShown = useRef(false);
    const speaking = useRef(false);
    const autoTimer = useRef<number>(0);
    const prevLen = useRef(0);
    const busyRef = useRef(false);

    const log = useCallback((text: string, kind = "info") => setTele((t) => [...t.slice(-60), { t: hhmmss(), text: text.toUpperCase(), kind }]), []);

    const say = useCallback((text: string) => {
        log(`JARVIS> ${text.length > 140 ? text.slice(0, 137) + "…" : text}`, "ai");
        speaking.current = true;
        setMode("SPEAKING");
        speak(text, (line) => setReply(line), () => { speaking.current = false; setMode("IDLE"); setReply(text); });
    }, [log]);

    const refresh = useCallback(async () => {
        getJson<Gate[]>("/api/gates").then(setGates).catch(() => {});
        getJson<Suggestion[]>("/api/suggestions").then(setSuggestions).catch(() => {});
        const [s, c, p, a, x] = await Promise.all([
            getJson<Status>("/api/status").catch(() => null),
            getJson<College>("/api/college").catch(() => null),
            getJson<{ projects: Project[] }>("/api/projects").catch(() => ({ projects: [] })),
            getJson<Approval[]>("/api/approvals").catch(() => []),
            getJson<Action[]>("/api/actions").catch(() => [])
        ]);
        setStatus(s); setCollege(c); setProjects(p.projects); setApprovals(a); setActions(x);
        return { s, c };
    }, []);

    // On a phone, focusing the box would pop the keyboard up after every tap, so only on a Mac.
    const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
    const focusBox = () => { if (touch) return; try { cmd.current?.focus({ preventScroll: true }); } catch { /* ignore */ } };

    const onEvent = useCallback((e: JarvisEvent) => {
        if (e.type === "step") {
            setSteps((all) => {
                const i = all.findIndex((s) => s.id === e.id);
                const next = { id: e.id, text: e.text, state: e.state, at: hhmmss() };
                return i >= 0 ? all.map((s, k) => (k === i ? next : s)) : [...all, next];
            });
            if (e.state === "fail") log(e.text, "bad");
        }
        if (e.type === "document") {
            setDocList(null); setDoc({ id: e.id, title: e.title, v: Date.now() }); log(`DOCUMENT: ${e.title}`, "ok");
            // If you're in another app, the HUD isn't what you're looking at: open it in a browser window too.
            if (!document.hasFocus() || document.hidden) postJson(`/api/documents/${e.id}/open`).catch(() => {});
        }
        if (e.type === "map") setMap({ title: e.title, embed: e.embed, open: e.open });
        if (e.type === "link") setLinks((l) => (l.some((x) => x.url === e.url) ? l : [...l, { url: e.url, label: e.label }].slice(0, 6)));
        if (e.type === "sources") setSources((s) => [...s, ...e.items].slice(0, 8));
        if (e.type === "approval") { log(`WAITING FOR APPROVAL: ${e.summary}`, "warn"); getJson<Approval[]>("/api/approvals").then(setApprovals).catch(() => {}); }
        if (e.type === "gate") { log(`NEEDS YOUR OK: ${e.title.slice(0, 120)}`, "warn"); getJson<Gate[]>("/api/gates").then(setGates).catch(() => {}); }
        if (e.type === "error") log(e.detail || e.message, "bad");
        if (e.type === "remembered") { log(`REMEMBERED: ${e.fact}`, "ok"); getJson<Action[]>("/api/actions").then(setActions).catch(() => {}); }
        if (e.type === "stats") {
            if (e.model === "local") { log(`ANSWERED INSTANTLY · NO CLAUDE USAGE · ${(e.totalMs / 1000).toFixed(1)}S`, "info"); return; }
            const name = (/haiku/.test(e.model) ? "HAIKU" : /sonnet/.test(e.model) ? "SONNET" : /opus/.test(e.model) ? "OPUS" : e.model.toUpperCase()) + (/plan/.test(e.model) ? " (PLAN)" : "");
            log(`${name} (${e.reason.toUpperCase()}) · FIRST WORD ${e.firstWordMs === null ? "—" : (e.firstWordMs / 1000).toFixed(1) + "S"} · ${e.toolCalls} TOOL${e.toolCalls === 1 ? "" : "S"} · ${(e.totalMs / 1000).toFixed(1)}S TOTAL${e.tokensIn ? ` · ${(e.tokensIn / 1000).toFixed(1)}K TOKENS IN (${Math.round(((e.tokensCached || 0) / e.tokensIn) * 100)}% CACHED)` : ""}`, "info");
        }
    }, [log]);

    const addFiles = useCallback(async (list: FileList | File[]) => {
        for (const f of Array.from(list)) {
            try { const a = await readFile(f); setFiles((cur) => [...cur, a].slice(0, 10)); log(`ATTACHED: ${f.name}`, "info"); }
            catch (err: any) { log(err.message, "bad"); alert(err.message); }
        }
    }, [log]);

    // Drag files onto the window, or paste a screenshot.
    useEffect(() => {
        const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
        const over = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } };
        const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
        const drop = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); setDragging(false); if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files); };
        const paste = (e: ClipboardEvent) => {
            const pics = Array.from(e.clipboardData?.files || []);
            if (pics.length) { e.preventDefault(); addFiles(pics); }
        };
        window.addEventListener("dragover", over); window.addEventListener("dragleave", leave);
        window.addEventListener("drop", drop); window.addEventListener("paste", paste);
        return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); window.removeEventListener("paste", paste); };
    }, [addFiles]);

    const sendRef = useRef<((t: string) => void) | null>(null);
    // The request that's running now, so a new message can interrupt it.
    const running = useRef<{ ctl: AbortController; done: Promise<void>; title: string } | null>(null);
    const stepsRef = useRef<Step[]>([]);
    const cutOff = useRef<string | undefined>(undefined); // what was interrupted, for the next message
    stepsRef.current = steps;

    /** Stop whatever Jarvis is doing (talking, thinking, a build, a Chrome task). Returns what was cut off. */
    const interrupt = useCallback(async (): Promise<string | undefined> => {
        stopSpeaking(); speaking.current = false;
        const r = running.current;
        if (!r) return undefined;
        const done = stepsRef.current.filter((s) => s.state === "done").map((s) => s.text).slice(-8);
        const what = `"${r.title}"${done.length ? `; steps done so far: ${done.join("; ")}` : ""}`;
        r.ctl.abort();
        postJson("/api/chat/stop", { conversationId: CONVERSATION }).catch(() => {});
        await r.done.catch(() => {});
        log("INTERRUPTED — LISTENING", "warn");
        cutOff.current = what;
        return what;
    }, [log]);

    const send = useCallback(async (text: string) => {
        const attached = filesRef.current;
        setFiles([]);
        if (/^(stop|quiet|enough|cancel|hold on|wait)\b[\s\S]{0,15}$/i.test(text)) { await interrupt(); setMode("IDLE"); return; }
        const interrupted = busyRef.current ? await interrupt() : cutOff.current;
        cutOff.current = undefined;
        const ctl = new AbortController();
        let finish: () => void = () => {};
        running.current = { ctl, done: new Promise<void>((r) => (finish = r)), title: text.slice(0, 120) };
        busyRef.current = true; setBusy(true);
        stopSpeaking(); speaking.current = false;
        log(`YOU> ${text}${attached.length ? ` [${attached.map((f) => f.name).join(", ")}]` : ""}`, "you");
        setMode("PROCESSING"); setReply(`“${text}”`); setSteps([]); setSources([]); setMap(null); setLinks([]);
        setOpsTitle(text.length > 50 ? text.slice(0, 47) + "…" : text);
        let answer = "", failed = false;
        const sentAt = performance.now();
        // Speak the reply sentence by sentence while it's still being written.
        let voice: SpeechStream | null = null;
        let pending = "", spoken = "";
        const sayLine = (s: string) => {
            if (!s.trim()) return;
            if (!voice) {
                speaking.current = true; setMode("SPEAKING");
                voice = startSpeech((line) => setReply(line), () => {
                    speaking.current = false;
                    setMode(busyRef.current ? "PROCESSING" : "IDLE");
                    if (!busyRef.current) setReply(answer || spoken.trim()); // leave the whole reply on screen
                }, (eng) => log(`VOICE (${eng === "kokoro" ? "KOKORO" : "MAC"}) STARTED ${((performance.now() - sentAt) / 1000).toFixed(1)}S AFTER YOU SENT IT`, "info"));
            }
            spoken += " " + s;
            voice.push(s);
        };
        try {
            await stream("/api/chat", { conversationId: CONVERSATION, text, interrupted, files: attached.map(({ name, type, data }) => ({ name, type, data })) }, (e) => {
                onEvent(e);
                if (e.type === "delta") {
                    pending += e.text;
                    let m: RegExpMatchArray | null;
                    while ((m = pending.match(/^([\s\S]*?[.!?])(\s+)/))) { sayLine(m[1]); pending = pending.slice(m[0].length); }
                }
                if (e.type === "delta_end") { sayLine(pending); pending = ""; }
                if (e.type === "reply") answer = e.text;
                if (e.type === "error") { answer = e.message; failed = true; }
            }, ctl.signal);
        } catch (err: any) {
            if (ctl.signal.aborted) { finish(); return; } // interrupted: the new message takes over
            answer = err.message; failed = true; log(answer, "bad");
        }
        if (ctl.signal.aborted) { finish(); return; }
        running.current = null; finish();
        busyRef.current = false; setBusy(false);
        sayLine(pending);
        if (answer) {
            log(`JARVIS> ${answer.length > 140 ? answer.slice(0, 137) + "…" : answer}`, failed ? "bad" : "ai");
            // Anything in the final answer that wasn't streamed (errors, fallbacks) still gets said.
            const norm = (s: string) => s.replace(/\s+/g, " ").trim();
            if (failed || !norm(spoken).includes(norm(answer))) sentences(answer).forEach(sayLine);
        }
        if (voice) (voice as SpeechStream).finish();
        else setMode("IDLE");
        refresh();
        focusBox();
    }, [log, onEvent, refresh, say, interrupt]);

    sendRef.current = send;

    // Suggestions Jarvis finds on its own: check the list every minute; say urgent new ones.
    useEffect(() => {
        const poll = async () => {
            const list = await getJson<Suggestion[]>("/api/suggestions").catch(() => null);
            if (!list) return;
            setSuggestions(list);
            if (seenSuggestions.current === null) { seenSuggestions.current = new Set(list.map((x) => x.id)); return; }
            for (const x of list) {
                if (seenSuggestions.current.has(x.id)) continue;
                seenSuggestions.current.add(x.id);
                log(`SUGGESTION: ${x.title}`, x.urgency === "now" ? "warn" : "info");
                if (x.urgency === "now" && !busyRef.current && !speaking.current) say(`Sir, a quick heads-up. ${x.title}.`);
            }
        };
        poll();
        const t = setInterval(poll, 60_000);
        return () => clearInterval(t);
    }, [log, say]);
    const doSuggestion = async (x: Suggestion) => {
        await postJson(`/api/suggestions/${x.id}/done`).catch(() => {});
        setSuggestions((l) => l.filter((y) => y.id !== x.id));
        send(x.action || x.title);
    };
    const snoozeSuggestion = async (x: Suggestion) => {
        await postJson(`/api/suggestions/${x.id}/snooze`, { minutes: 180 }).catch(() => {});
        setSuggestions((l) => l.filter((y) => y.id !== x.id));
        log(`SNOOZED 3H: ${x.title}`, "info");
    };
    const dismissSuggestion = async (x: Suggestion) => {
        await postJson(`/api/suggestions/${x.id}/dismissed`).catch(() => {});
        setSuggestions((l) => l.filter((y) => y.id !== x.id));
    };
    const checkSuggestions = async () => {
        setChecking(true); log("LOOKING FOR ANYTHING WORTH MENTIONING", "info");
        try {
            const fresh = await postJson<Suggestion[]>("/api/suggestions/check");
            log(fresh.length ? `${fresh.length} NEW SUGGESTION${fresh.length === 1 ? "" : "S"}` : "NOTHING NEEDS YOUR ATTENTION RIGHT NOW", "ok");
            fresh.forEach((x) => seenSuggestions.current?.add(x.id));
            setSuggestions(await getJson<Suggestion[]>("/api/suggestions"));
        } catch (err: any) { log(err.message, "bad"); }
        setChecking(false);
    };

    const scan = useCallback(async () => {
        if (busyRef.current) return;
        busyRef.current = true; setBusy(true);
        setMode("PROCESSING"); setSteps([]); setSources([]); setOpsTitle("Learn my projects");
        log("LEARNING YOUR PROJECTS", "info");
        let summary = "";
        try {
            await stream("/api/scan", {}, (e) => {
                onEvent(e);
                if (e.type === "done") summary = `I've looked through ${e.local} project folders and ${e.repos} GitHub repos. ${e.queued} notes are waiting for your approval on the right.`;
                if (e.type === "error") summary = e.message;
            });
        } catch (err: any) { summary = err.message; }
        busyRef.current = false; setBusy(false); setMode("IDLE");
        await refresh();
        if (summary) say(summary);
    }, [log, onEvent, refresh, say]);

    const approveOne = async (id: string) => {
        const card = approvals.find((a) => a.id === id);
        try {
            await postJson(`/api/approvals/${id}/approve`); log("APPROVED", "ok");
            // Approving a self-improvement only makes the separate copy; now Jarvis builds it there.
            if (card?.kind === "selfop" && card.op === "restart") {
                // Jarvis restarts: wait for it to go down and come back, then reload the screen.
                log("RESTARTING — THE SCREEN RELOADS BY ITSELF IN ABOUT 20 SECONDS", "warn");
                let wentDown = false; const t0 = Date.now();
                const iv = setInterval(async () => {
                    const up = await fetch("/api/status").then((r) => r.ok).catch(() => false);
                    if (!up) wentDown = true;
                    if ((up && wentDown) || Date.now() - t0 > 90_000) { clearInterval(iv); location.reload(); }
                }, 2000);
                return;
            }
            if (card?.kind === "selfop") { refresh(); return; }
            if (card?.kind === "self") { refresh(); send(`I approved your self-improvement (slug: ${card.slug}). Go ahead and build it with build_self_improvement.`); return; }
        }
        catch (err: any) { log(err.message, "bad"); alert(err.message); }
        refresh();
    };
    const rejectOne = async (id: string) => { await postJson(`/api/approvals/${id}/reject`); log("REJECTED", "warn"); refresh(); };
    const approveAll = async () => {
        // Bulk-approve memory notes and new/changed calendar events. Emails, deletions and Docs need their own click.
        const memOnly = approvals.filter((a) => a.kind === "write_memory" || (a.kind === "google" && ["calendar_event", "calendar_update"].includes(a.google.action)));
        if (!confirm(`Approve all ${memOnly.length} memory notes and calendar events? (Emails, deletions and Google Docs still need their own click.)`)) return;
        for (const a of memOnly) { try { await postJson(`/api/approvals/${a.id}/approve`); } catch (err: any) { log(err.message, "bad"); } }
        log("APPROVED ALL", "ok"); refresh();
    };
    const answerGate = async (g: Gate, ok: boolean) => {
        try { await postJson(`/api/gates/${g.id}/${ok ? "allow" : "deny"}`); log(`${ok ? "ALLOWED" : "DENIED"}: ${g.title.slice(0, 100)}`, ok ? "ok" : "warn"); }
        catch (err: any) { log(err.message, "bad"); }
        getJson<Gate[]>("/api/gates").then(setGates).catch(() => {});
    };
    const stopBuild = async () => { await postJson("/api/build/stop").catch(() => {}); log("STOPPING THE BUILD", "warn"); };
    const building = busy && steps.some((s) => s.id.startsWith("b-"));

    const googleClick = async () => {
        const g = status?.google;
        if (g?.connected) {
            if (!confirm(`Disconnect Google${g.email ? ` (${g.email})` : ""}? Jarvis will stop seeing your Gmail, Calendar and Drive.`)) return;
            await postJson("/api/google/disconnect"); log("GOOGLE DISCONNECTED", "warn"); refresh(); return;
        }
        if (!g?.configured) { alert("First add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env and restart Jarvis. The README has the steps (\"Connect Google\")."); return; }
        window.open("/api/google/connect", "_blank", "noopener");
        log("FINISH SIGNING IN TO GOOGLE IN THE NEW TAB", "info");
        const t = setInterval(async () => { const s = await getJson<Status>("/api/status").catch(() => null); if (s?.google?.connected) { clearInterval(t); setStatus(s); log(`GOOGLE CONNECTED${s.google.email ? `: ${s.google.email}` : ""}`, "ok"); } }, 3000);
        setTimeout(() => clearInterval(t), 5 * 60_000);
    };
    // Delete a document Jarvis made (it moves to a trash folder for 30 days). Asks first.
    const deleteDoc = async (id: string, title: string) => {
        if (!confirm(`Delete “${title}”?\n\nIt moves to the documents trash folder for 30 days, so it can be put back by hand.`)) return;
        try {
            await deleteJson(`/api/documents/${id}`);
            log(`DELETED DOCUMENT: ${title}`, "warn");
            setDoc(null);
            setDocList(await getJson<DocMeta[]>("/api/documents").catch(() => []));
        } catch (err: any) { alert(err.message); }
    };
    const docToGoogle = async (id: string) => {
        try { await postJson(`/api/documents/${id}/to-google`); log("GOOGLE DOC WAITING FOR YOUR APPROVAL", "warn"); refresh(); }
        catch (err: any) { alert(err.message); }
    };

    // VOICE: cycle through the AI voices (Kokoro, on this Mac) and the Mac's own voice.
    const VOICE_KEYS = ["bm_george", "bm_lewis", "bm_daniel", "bm_fable", "am_michael", "am_fenrir", "mac"];
    const VOICE_NAMES: Record<string, string> = { bm_george: "GEORGE", bm_lewis: "LEWIS", bm_daniel: "DANIEL", bm_fable: "FABLE", am_michael: "MICHAEL", am_fenrir: "FENRIR", mac: "MAC" };
    const currentVoice = () => (localStorage.getItem("zj_engine") === "mac" ? "mac" : localStorage.getItem("zj_kvoice") || "bm_george");
    useEffect(() => { setVoiceLabel(VOICE_NAMES[currentVoice()] || "GEORGE"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    const nextVoice = () => {
        const next = VOICE_KEYS[(VOICE_KEYS.indexOf(currentVoice()) + 1) % VOICE_KEYS.length];
        if (next === "mac") localStorage.setItem("zj_engine", "mac");
        else { localStorage.setItem("zj_engine", "kokoro"); localStorage.setItem("zj_kvoice", next); }
        setVoiceLabel(VOICE_NAMES[next]);
        say(next === "mac" ? "This is the Mac voice, sir." : "Very good, sir. This is how I'll sound.");
    };

    const undoOne = async (a: Action) => {
        if (!confirm(`Undo this?\n\n${a.summary}`)) return;
        try { await postJson(`/api/actions/${a.id}/undo`); log(`UNDONE: ${a.summary}`, "warn"); }
        catch (err: any) { alert(err.message); }
        refresh();
    };

    // Dictation (Wispr Flow etc.): a whole phrase lands at once → send after a short pause.
    const onInput = () => {
        const el = cmd.current!;
        el.style.height = "auto"; el.style.height = Math.min(180, el.scrollHeight) + "px";
        const added = el.value.length - prevLen.current;
        prevLen.current = el.value.length;
        clearTimeout(autoTimer.current); setPending(false);
        if (autoSend && added >= 4 && el.value.trim()) {
            setPending(true);
            autoTimer.current = window.setTimeout(() => { setPending(false); submit(); }, 1600);
        }
    };
    const submit = () => {
        const el = cmd.current!;
        const v = el.value.trim();
        clearTimeout(autoTimer.current); setPending(false);
        if (!v && !filesRef.current.length) return;
        el.value = ""; prevLen.current = 0; el.style.height = "auto";
        send(v || "Have a look at this.");
    };

    const toggleWake = async () => {
        if (wakeOn) { wake.current?.stop(); wake.current = null; setWakeOn(false); localStorage.setItem("zj_wake", "off"); log("WAKE OFF", "info"); return; }
        wake.current = await startWake(
            (source, command) => {
                log(`WAKE: ${source}`, "ok");
                if (command.length > 2) { send(command); return; } // "Hey Jarvis, …" interrupts whatever it's doing
                // "Hey Jarvis" or a double clap: answer, then open the mic for a few seconds.
                (busyRef.current ? interrupt() : Promise.resolve(undefined)).then(() => {
                    speaking.current = true; setMode("SPEAKING");
                    speak("Yes, sir?", (line) => setReply(line), () => { speaking.current = false; listenAfterWake(); });
                });
            },
            (msg) => {
                log(msg, "warn");
                // Say once why the window didn't come forward, so it can be fixed.
                if (/^WAKE: /.test(msg) && !wakeHintShown.current) { wakeHintShown.current = true; setReply(msg.replace(/^WAKE: /, "")); }
            },
            () => speaking.current
        );
        setWakeOn(true); localStorage.setItem("zj_wake", "on"); log("WAKE ON — SAY 'HEY JARVIS' OR CLAP TWICE", "ok");
    };

    // Mic on after a wake: pause the wake word, listen, then go back to waiting for "Hey Jarvis".
    const listenAfterWake = () => {
        wake.current?.pause();
        const stop = listenOnce((t) => send(t), (on) => setMode(on ? "LISTENING" : busyRef.current ? "PROCESSING" : "IDLE"), {
            silenceMs: 8000,
            onEnd: (heard) => { if (!heard) log("NOTHING HEARD — MIC OFF", "info"); wake.current?.resume(); }
        });
        if (!stop) { wake.current?.resume(); focusBox(); log("VOICE INPUT ISN'T AVAILABLE HERE — TYPE OR USE WISPR", "warn"); }
    };

    const orbClick = () => {
        if (speaking.current) { stopSpeaking(); speaking.current = false; setMode("IDLE"); return; }
        const stop = listenOnce((t) => send(t), (on) => setMode(on ? "LISTENING" : "IDLE"));
        if (!stop) log("VOICE INPUT NEEDS CHROME — OR USE WISPR IN THE BOX", "warn");
    };

    useEffect(() => {
        (async () => {
            const { s, c } = await refresh();
            log(s ? "SYSTEMS ONLINE" : "CAN'T REACH THE JARVIS SERVER", s ? "ok" : "bad");
            if (!s) return;
            const hr = new Date().getHours();
            const part = hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
            const next = c?.timeline?.[0];
            // First open of the day (after 5am): the morning brief instead of a plain greeting.
            const todayKey = new Date().toDateString();
            let lastBrief: string | null = null;
            try { lastBrief = localStorage.getItem("zj_brief_day"); } catch { /* ignore */ }
            // Sunday from 5pm, first open: the weekly review (done, slipped, next week's priorities).
            const now = new Date();
            const weekKey = now.getDay() === 0 ? now.toDateString() : "";
            let lastReview: string | null = null;
            try { lastReview = localStorage.getItem("zj_review_week"); } catch { /* ignore */ }
            if (s.ai && weekKey && hr >= 17 && lastReview !== weekKey) {
                try { localStorage.setItem("zj_review_week", weekKey); localStorage.setItem("zj_brief_day", todayKey); } catch { /* ignore */ }
                log("WEEKLY REVIEW", "info");
                sendRef.current?.(`${part}. Give me my weekly review.`);
            } else if (s.ai && hr >= 5 && lastBrief !== todayKey) {
                try { localStorage.setItem("zj_brief_day", todayKey); } catch { /* ignore */ }
                log("MORNING BRIEF", "info");
                sendRef.current?.(`${part}. Give me my brief for today.`);
            } else say(!s.ai
                ? `${part}, sir. I need an Anthropic API key in the .env file before I can think. Everything else is ready.`
                : `${part}, sir. ${next ? `Next on your timeline: ${next.what}, ${next.when}.` : ""} ${s.lastScan ? "" : "Press Learn my projects so I can get to know what you've built."}`.trim());
            if (localStorage.getItem("zj_wake") === "on") toggleWake();
        })();
        onVoiceSlow((msg) => log(msg, "warn"));
        onSpeechBlocked((b) => {
            setVoiceBlocked(b);
            if (b) { speaking.current = false; setMode("IDLE"); }
            else { speaking.current = true; setMode("SPEAKING"); }
        });
        // The first click or keypress unlocks the voice (Safari blocks it until then).
        const unlock = () => { unlockSpeech(); };
        document.addEventListener("pointerdown", unlock, true);
        document.addEventListener("keydown", unlock, true);
        const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); focusBox(); } };
        document.addEventListener("keydown", k);
        return () => {
            document.removeEventListener("keydown", k);
            document.removeEventListener("pointerdown", unlock, true);
            document.removeEventListener("keydown", unlock, true);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const hint = voiceBlocked && mode !== "PROCESSING" ? (touch ? "TAP ANYWHERE TO TURN ON JARVIS'S VOICE" : "CLICK ANYWHERE TO ENABLE JARVIS'S VOICE") : mode === "LISTENING" ? "LISTENING…" : mode === "PROCESSING" ? "WORKING…" : mode === "SPEAKING" ? "SPEAKING · CLICK ORB TO STOP"
        : pending ? "DICTATION RECEIVED · SENDING… · TYPE OR ESC TO CANCEL"
        : touch ? "TAP THE ORB TO TALK"
        : `${wakeOn ? "SAY “HEY JARVIS” OR CLAP TWICE · " : ""}HOLD FN TO DICTATE WITH WISPR · OR CLICK THE ORB`;

    return (
        <div id="hud" className={`m-${mTab}${menuOpen ? " menu-open" : ""}`} tabIndex={0} style={{ gridTemplateRows: "auto minmax(0,1fr)" }} onPointerDown={(e) => { if (!(e.target as HTMLElement).closest("button,a,textarea,input,select,pre")) setTimeout(focusBox, 0); }}>
            <div className="mbar">
                <b>J.A.R.V.I.S.</b>
                <MiniClock />
                {approvals.length + gates.length > 0 && <button type="button" className="mbadge" onClick={() => { setMTab("approvals"); document.querySelector(".mtabs")?.scrollIntoView({ behavior: "smooth" }); }}>{approvals.length + gates.length} TO APPROVE</button>}
                <button type="button" className="btn sm" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? "✕" : "☰"}</button>
            </div>
            <header className="hdr" onClick={(e) => { if ((e.target as HTMLElement).closest("button")) setMenuOpen(false); }}>
                <div className="hl">
                    <div className="panel brand on">
                        <h1>J.A.R.V.I.S.</h1>
                        <div className="sub">PERSONAL SYSTEM · ZACH CARIÑO</div>
                        <div className="obj-line">OBJECTIVE: {college?.target ? college.target.toUpperCase() : "SET YOUR GOAL IN MEMORY/COLLEGE.MD"}</div>
                    </div>
                    <div className="pills on">
                        {[
                            [`AI ${status?.ai ? "ONLINE" : "NO KEY"}`, !!status?.ai],
                            [`GITHUB ${status?.github === "private+public" ? "FULL" : "PUBLIC"}`, status?.github === "private+public"],
                            [`${status?.projectsFound ?? 0} PROJECTS`, (status?.projectsFound ?? 0) > 0],
                            [`MEMORY ${status?.memoryFiles ?? 0}`, true]
                        ].map(([label, ok]) => <span className="pill" key={String(label)}><i className={`dot${ok ? "" : " down"}`} />{label}</span>)}
                        <button type="button" className="pill pbtn" onClick={googleClick} title={status?.google?.email || "Connect Gmail, Calendar and Drive"}>
                            <i className={`dot${status?.google?.connected ? "" : " down"}`} />{status?.google?.connected ? "GOOGLE ON" : "CONNECT GOOGLE"}
                        </button>
                    </div>
                </div>
                <div className="hr">
                    <div className="panel navp on">
                        <button className="btn sm" type="button" onClick={() => { postJson("/api/chat/reset", { conversationId: CONVERSATION }); log("NEW CONVERSATION", "info"); }}>NEW CHAT</button>
                        <button className="btn sm" type="button" disabled={busy} onClick={scan}>LEARN MY PROJECTS</button>
                        <button className="btn sm" type="button" onClick={() => { setDoc(null); getJson<DocMeta[]>("/api/documents").then(setDocList).catch(() => setDocList([])); }}>DOCUMENTS</button>
                        <button className="btn sm" type="button" disabled={busy} onClick={() => send("Give me my brief for today.")}>BRIEF</button>
                        <button className="btn sm" type="button" disabled={busy} onClick={() => send("Give me my weekly review.")}>WEEK</button>
                        <button className={`btn sm${wakeOn ? " on" : ""}`} type="button" onClick={toggleWake}>WAKE: {wakeOn ? "ON" : "OFF"}</button>
                        <button className="btn sm" type="button" onClick={nextVoice} title="Change Jarvis's voice">VOICE: {voiceLabel}</button>
                    </div>
                    <Clock />
                </div>
            </header>

            <main className="main">
                <div className="col">
                    <section className="panel on" data-m="college">
                        <div className="ptitle"><span>// COLLEGE</span><b>{college?.openItems.length ?? 0} OPEN ITEMS</b></div>
                        <div className="tl">
                            {college?.timeline.length ? college.timeline.filter((t) => t.daysLeft === null || t.daysLeft >= -7).slice(0, 6).map((t, i) => (
                                <div key={i} className={t.daysLeft === null ? "" : t.daysLeft < 0 ? "past" : t.daysLeft <= 14 ? "soon" : t.daysLeft <= 45 ? "near" : ""}>
                                    <span className="w">{t.when}{t.daysLeft !== null && <em>{t.daysLeft < 0 ? `${-t.daysLeft}d ago` : t.daysLeft === 0 ? "TODAY" : `${t.approx ? "~" : ""}${t.daysLeft}d`}</em>}</span>
                                    <span>{t.what}</span>
                                </div>
                            ))
                                : <div className="empty">Add your timeline to memory/college.md.</div>}
                        </div>
                    </section>
                    <section className="panel on projp" data-m="projects" style={{ flex: 1 }}>
                        <div className="ptitle"><span>// PROJECTS</span><b>{status?.lastScan ? "SCANNED" : "NOT SCANNED"}</b></div>
                        <div className="plist">
                            {projects.map((p) => (
                                <button className="pitem" type="button" key={p.name} onClick={() => send(`Tell me about my ${p.name} project: what it is, where it stands and what's unfinished.`)}>
                                    <b>{p.name}</b>
                                    <span>{p.stack?.join(" · ") || "—"}{p.lastCommit ? ` · ${new Date(p.lastCommit.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}</span>
                                </button>
                            ))}
                            {!projects.length && <div className="empty">No projects found in your projects folder.</div>}
                        </div>
                    </section>
                    <Recall />
                    <section className="panel on" data-m="feed" style={{ flex: 1 }}>
                        <div className="ptitle"><span>// TELEMETRY</span><b>FEED</b></div>
                        <div className="log">{tele.map((l, i) => <div key={i} className={`ll k-${l.kind}`}><span className="lt">{l.t}</span><span className="lx">{l.text}</span></div>)}</div>
                    </section>
                </div>

                <section className="center">
                    <Orb mode={mode} onClick={orbClick} />
                    <div className="status on"><i className={`sdot ${mode}`} /><span>{hint}</span></div>
                    <p className="reply on" aria-live="polite">{reply}</p>
                    {(steps.length > 0 || sources.length > 0) && (
                        <section className="panel ops">
                            <div className="ptitle"><span>// LIVE OPERATIONS</span>{building ? <button className="btn sm no" type="button" onClick={stopBuild}>STOP BUILD</button> : <b>{opsTitle.toUpperCase()}</b>}</div>
                            <ol className="opsteps">
                                {steps.map((s) => <li key={s.id} className={s.state}><span className="g">{s.state === "run" ? "◌" : s.state === "done" ? "✓" : s.state === "wait" ? "⏸" : "✕"}</span><span className="tx">{s.text}</span><span className="tm">{s.at}</span></li>)}
                            </ol>
                            {sources.length > 0 && <div className="srcs"><span className="k">SOURCES</span>{sources.map((s, i) => <a key={i} href={s.url} target="_blank" rel="noopener noreferrer">{s.title || s.url}</a>)}</div>}
                        </section>
                    )}
                    {(map || links.length > 0) && (
                        <section className="panel results">
                            {map && (
                                <div className="mapbox">
                                    <div className="ptitle"><span>// MAP</span><b>{map.title.toUpperCase()}</b></div>
                                    <iframe title={`Map: ${map.title}`} src={map.embed} loading="lazy" referrerPolicy="no-referrer-when-downgrade" />
                                    <a className="btn sm" href={map.open} target="_blank" rel="noopener noreferrer">OPEN IN GOOGLE MAPS ↗</a>
                                </div>
                            )}
                            {links.length > 0 && (
                                <div className="linkrow">
                                    {links.map((l) => <a key={l.url} className="btn sm" href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}>{l.label.toUpperCase()} ↗</a>)}
                                </div>
                            )}
                            <button className="btn sm close" type="button" onClick={() => { setMap(null); setLinks([]); }}>CLOSE</button>
                        </section>
                    )}
                    {files.length > 0 && (
                        <div className="attachrow">
                            {files.map((f, i) => (
                                <span key={i} className="achip" title={f.name}>
                                    {f.preview ? <img src={f.preview} alt="" /> : <b>{f.type === "application/pdf" ? "PDF" : "TXT"}</b>}
                                    <span>{f.name}</span>
                                    <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, k) => k !== i))}>✕</button>
                                </span>
                            ))}
                        </div>
                    )}
                    <div className="ctl on">
                        <form className="cmd" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                            <label className="sr" htmlFor="cmd">Talk to Jarvis</label>
                            <textarea id="cmd" ref={cmd} rows={1} className={pending ? "pending" : ""} spellCheck={false}
                                placeholder={touch ? "ASK JARVIS…" : "I HAVE AN IDEA… / WHAT'S DUE NEXT? / HOW'S VEROVA DOING?"}
                                onInput={onInput}
                                onKeyDown={(e) => {
                                    if (e.key === "Escape" && pending) { clearTimeout(autoTimer.current); setPending(false); return; }
                                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); return; }
                                    if (pending && e.key.length === 1) { clearTimeout(autoTimer.current); setPending(false); }
                                }} />
                            <button type="button" className={`btn sm${autoSend ? " on" : ""}`} onClick={() => { const v = !autoSend; setAutoSend(v); localStorage.setItem("zj_autosend", v ? "on" : "off"); focusBox(); }}>AUTO-SEND: {autoSend ? "ON" : "OFF"}</button>
                            <input ref={fileInput} type="file" multiple hidden accept="image/*,.heic,.pdf,.txt,.md,.csv,.ics,.json" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
                            <button type="button" className="btn sm" onClick={() => fileInput.current?.click()} title="Attach photos, PDFs or text files (or drag them in, or paste)">ATTACH</button>
                            <button type="submit" className="btn" title={busy ? "Sending now interrupts what Jarvis is doing" : undefined}>SEND</button>
                        </form>
                    </div>
                </section>

                <nav className="mtabs" aria-label="Panels">
                    {([["approvals", `APPROVE${approvals.length + gates.length ? ` (${approvals.length + gates.length})` : ""}`], ["suggest", `SUGGESTS${suggestions.length ? ` (${suggestions.length})` : ""}`], ["college", "COLLEGE"], ["projects", "PROJECTS"], ["log", "LOG"], ["feed", "FEED"]] as const).map(([k, label]) => (
                        <button key={k} type="button" className={`btn sm${mTab === k ? " on" : ""}`} onClick={() => setMTab(k)}>{label}</button>
                    ))}
                </nav>
                <div className="col">
                    <section className="panel on sugg" data-m="suggest" style={{ flex: suggestions.length ? 1.2 : 0.4 }}>
                        <div className="ptitle"><span>// JARVIS SUGGESTS</span><button className="btn sm" type="button" disabled={checking} onClick={checkSuggestions}>{checking ? "CHECKING…" : "CHECK NOW"}</button></div>
                        <div className="queue">
                            {suggestions.map((x) => (
                                <div key={x.id} className={`prop sg ${x.urgency}`}>
                                    <p className="say">{x.title}</p>
                                    {x.detail && <p className="bal">{x.detail}</p>}
                                    <div className="acts">
                                        <button type="button" className="btn sm no" onClick={() => dismissSuggestion(x)}>DISMISS</button>
                                        <button type="button" className="btn sm" onClick={() => snoozeSuggestion(x)}>LATER</button>
                                        <button type="button" className="btn sm ok" onClick={() => doSuggestion(x)}>{x.action ? "DO IT" : "TELL ME MORE"}</button>
                                    </div>
                                </div>
                            ))}
                            {!suggestions.length && <div className="empty">Nothing right now. Jarvis watches your deadlines, calendar, email and builds and speaks up when something's worth it.</div>}
                        </div>
                    </section>
                    <section className="panel on" data-m="approvals" style={{ flex: 2 }}>
                        <div className="ptitle"><span>// AWAITING APPROVAL</span><b>{approvals.length + gates.length}</b></div>
                        {approvals.length > 1 && <div className="qhead"><span className="k">NOTHING CHANGES UNTIL YOU APPROVE</span><button className="btn sm ok" type="button" onClick={approveAll}>APPROVE ALL</button></div>}
                        <div className="queue">
                            {gates.map((g) => <GateCard key={g.id} g={g} onAnswer={(ok) => answerGate(g, ok)} />)}
                            {approvals.map((a) => <ApprovalCard key={a.id} a={a} onApprove={() => approveOne(a.id)} onReject={() => rejectOne(a.id)} />)}
                            {!approvals.length && !gates.length && <div className="empty">Nothing waiting. When Jarvis wants to remember something or save a plan, it shows up here first.</div>}
                        </div>
                    </section>
                    <section className="panel on" data-m="log" style={{ flex: 1 }}>
                        <div className="ptitle"><span>// ACTION LOG</span><b>UNDO-ABLE</b></div>
                        <div className="ledger">
                            {actions.slice(0, 30).map((a) => (
                                <div key={a.id} className={`lrow${a.undone ? " undone" : ""}`}>
                                    <div><span className="lt">{hhmmss(new Date(a.at))} </span>{a.summary}</div>
                                    {a.undone || a.undoable === false ? <span /> : <button className="btn sm no" type="button" onClick={() => undoOne(a)}>UNDO</button>}
                                </div>
                            ))}
                            {!actions.length && <div className="empty">Approved changes appear here and can be undone.</div>}
                        </div>
                    </section>
                </div>
            </main>
            {dragging && <div className="dropzone"><b>DROP TO SHOW JARVIS</b><span>Photos, PDFs and text files</span></div>}
            {(doc || docList) && (
                <div className="docview" role="dialog" aria-label={doc ? doc.title : "Documents"}>
                    <div className="dochead">
                        <span className="k">// {doc ? "DOCUMENT" : "DOCUMENTS"}</span>
                        <b>{doc ? doc.title.toUpperCase() : `${docList?.length ?? 0} SAVED`}</b>
                        <div className="docacts">
                            {doc && <a className="btn sm" href={`/api/documents/${doc.id}/view`} target="_blank" rel="noopener noreferrer">OPEN IN BROWSER ↗</a>}
                            {doc && <a className="btn sm" href={`/api/documents/${doc.id}/file`}>DOWNLOAD</a>}
                            {doc && status?.google?.connected && <button className="btn sm" type="button" onClick={() => docToGoogle(doc.id)}>SAVE TO GOOGLE</button>}
                            {doc && <button className="btn sm" type="button" onClick={() => { setDoc(null); getJson<DocMeta[]>("/api/documents").then(setDocList).catch(() => setDocList([])); }}>ALL DOCUMENTS</button>}
                            {doc && <button className="btn sm no" type="button" onClick={() => deleteDoc(doc.id, doc.title)}>DELETE</button>}
                            <button className="btn sm no" type="button" onClick={() => { setDoc(null); setDocList(null); }}>CLOSE</button>
                        </div>
                    </div>
                    {doc ? (
                        <iframe key={doc.v} title={doc.title} src={`/api/documents/${doc.id}/view?v=${doc.v}`} />
                    ) : (
                        <div className="doclist">
                            {docList?.map((d) => (
                                <div key={d.id} className="docrow">
                                    <button type="button" className="pitem" onClick={() => setDoc({ id: d.id, title: d.title, v: Date.now() })}>
                                        <b>{d.title}</b>
                                        <span>{({ html: "Page", markdown: "Document", xlsx: "Spreadsheet", pptx: "Slides" } as const)[d.format]} · {new Date(d.updated).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{d.versions > 1 ? ` · ${d.versions} versions` : ""}</span>
                                    </button>
                                    <button type="button" className="btn sm no docdel" title={`Delete ${d.title}`} aria-label={`Delete ${d.title}`} onClick={() => deleteDoc(d.id, d.title)}>DELETE</button>
                                </div>
                            ))}
                            {docList && !docList.length && <div className="empty">No documents yet. Ask Jarvis to write you a plan, notes or a comparison.</div>}
                        </div>
                    )}
                </div>
            )}
            <div className="fx" aria-hidden="true"><div className="vig" /></div>
        </div>
    );
}
