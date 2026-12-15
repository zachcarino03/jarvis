// Jarvis server — this Mac only (127.0.0.1). Serves the HUD and the API.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { config, ROOT } from "./config.ts";
import { listMemory, readMemory, collegeSummary } from "./memory.ts";
import { approve, listActions, listApprovals, rejectApproval, StaleError, undo } from "./approvals.ts";
import { cachedProjects, listProjectFolders } from "./projects.ts";
import { Interrupted, runTurn, resetConversation, type JarvisEvent } from "./agent.ts";
import { resetProConversation, runTurnPro } from "./pro.ts";
import { quickAnswer } from "./quick.ts";
import { learnProjects } from "./scan.ts";
import { answerGate, buildMode, buildRunning, hookDecision, listGates, stopBuild } from "./builder.ts";
import { deleteDocument, documentFile, documentPage, listDocuments, readDocument } from "./documents.ts";
import { authUrl, disconnect, finishSignIn, googleStatus } from "./google.ts";
import { proposeGoogle } from "./approvals.ts";
import { synthesize, ttsEnabled, ttsStatus, warmUp } from "./tts.ts";
import { checkNow, listSuggestions, markSuggestion, snoozeSuggestion, startProactive } from "./proactive.ts";
import { lastNudgeRun, runNudges, startNudges } from "./nudges/index.ts";
import { logChat, searchMemory, startIndex } from "./search/index.ts";
import { clearHistory, recordMessage } from "./history.ts";
import { checkReplyAgainstBrief } from "./brief.ts";

export const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "30mb" })); // room for attached photos and PDFs

// Only this computer's own pages may talk to Jarvis. The Host check stops DNS-rebinding
// tricks; the Origin check stops other websites from POSTing to localhost.
const localHosts = () => new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
const LOCAL_ORIGINS = new Set([`http://127.0.0.1:${config.port}`, `http://localhost:${config.port}`, "http://localhost:5173", "http://127.0.0.1:5173"]);
// Phone access: requests through Tailscale arrive with the Mac's Tailscale name as the Host.
// They need the passcode once; after that a long random cookie (HttpOnly, Secure) lets them in.
const remoteOn = () => !!(config.remoteHost && config.passcode && config.passcode.length >= 6);
const SESSIONS_FILE = () => path.join(config.dataDir, "phone-sessions.json");
const phoneSessions = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE(), "utf8")); } catch { return []; } })());
const saveSessions = () => fs.writeFileSync(SESSIONS_FILE(), JSON.stringify([...phoneSessions].slice(-20)), { mode: 0o600 });
const cookieOf = (req: express.Request) => (String(req.headers.cookie || "").match(/(?:^|;\s*)jarvis_session=([a-f0-9]{64})/) || [])[1];
let failedLogins: number[] = [];

app.use((req, res, next) => {
    const host = String(req.headers.host || "").toLowerCase();
    const origin = req.headers.origin;
    const viaVite = req.headers["x-jarvis-dev"] === "1" && /^(localhost|127\.0\.0\.1):5173$/.test(String(req.headers["x-forwarded-host"] || host));
    const remote = remoteOn() && host === config.remoteHost;
    if (!localHosts().has(host) && !viaVite && !remote) return res.status(403).send("Jarvis only answers on this Mac.");
    if (origin && !LOCAL_ORIGINS.has(origin) && !(remote && origin === `https://${config.remoteHost}`)) return res.status(403).send("Not allowed from that site.");
    if (!remote) return next();
    // From the phone: the login page and login call are open; everything else needs the cookie.
    if (req.path === "/api/login") return next();
    const sid = cookieOf(req);
    if (sid && phoneSessions.has(sid)) {
        if (req.path === "/api/wake") return res.status(403).json({ ok: false }); // only the Mac wakes itself
        return next();
    }
    if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Enter your passcode first." });
    res.type("html").send(LOGIN_PAGE);
});

const LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jarvis</title>
<meta name="apple-mobile-web-app-capable" content="yes"><link rel="apple-touch-icon" href="/jarvis-180.png">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#030a12;color:#bfefff;font:16px -apple-system,sans-serif}
form{display:flex;flex-direction:column;gap:14px;width:min(320px,86vw);text-align:center}h1{letter-spacing:.4em;font-weight:400;margin:0 0 8px;color:#37e3ff}
input{font-size:22px;padding:14px;border-radius:10px;border:1px solid #37e3ff55;background:#071624;color:#fff;text-align:center;letter-spacing:.2em}
button{font-size:16px;padding:14px;border-radius:10px;border:1px solid #37e3ff;background:#37e3ff22;color:#fff;letter-spacing:.2em}p{min-height:1.2em;color:#ff9b9b;margin:0}</style></head>
<body><form id="f"><h1>J.A.R.V.I.S.</h1><input id="p" type="password" inputmode="text" autocomplete="current-password" placeholder="PASSCODE" autofocus><button>UNLOCK</button><p id="m"></p></form>
<script>f.onsubmit=async(e)=>{e.preventDefault();m.textContent="";const r=await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({passcode:p.value})});if(r.ok)location.reload();else m.textContent=(await r.json().catch(()=>({}))).error||"Wrong passcode."}</script></body></html>`;

app.post("/api/login", (req, res) => {
    if (!remoteOn() || String(req.headers.host || "").toLowerCase() !== config.remoteHost) return res.status(404).json({ error: "Not here." });
    failedLogins = failedLogins.filter((t) => Date.now() - t < 10 * 60_000);
    if (failedLogins.length >= 5) return res.status(429).json({ error: "Too many tries. Wait 10 minutes." });
    const given = Buffer.from(String(req.body?.passcode || "")), want = Buffer.from(config.passcode);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) { failedLogins.push(Date.now()); return res.status(401).json({ error: "Wrong passcode." }); }
    const sid = crypto.randomBytes(32).toString("hex");
    phoneSessions.add(sid); saveSessions();
    res.setHeader("Set-Cookie", `jarvis_session=${sid}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${60 * 60 * 24 * 90}`);
    res.json({ ok: true });
});
app.post("/api/phone/forget", (_req, res) => { phoneSessions.clear(); saveSessions(); res.json({ ok: true }); }); // log every phone out

function sse(res: express.Response) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders?.();
    return (e: JarvisEvent | { type: "done"; [k: string]: unknown }) => res.write(`data: ${JSON.stringify(e)}\n\n`);
}

app.get("/api/status", (_req, res) => {
    res.json({
        ai: config.chatMode === "pro" || !!config.anthropicKey,
        chatMode: config.chatMode,
        model: config.model,
        github: config.githubToken ? "private+public" : "public only",
        projectsDir: config.projectsDir,
        projectsFound: listProjectFolders().length,
        memoryFiles: listMemory().length,
        lastScan: cachedProjects().scannedAt,
        pendingApprovals: listApprovals().length,
        building: buildRunning(),
        buildMode: buildMode(),
        google: googleStatus(),
        buildBudgetUsd: config.buildBudgetUsd
    });
});

app.get("/api/memory", (_req, res) => res.json(listMemory()));
app.get("/api/memory/file", (req, res) => {
    try { res.json({ path: req.query.path, content: readMemory(String(req.query.path || "")) }); }
    catch (err: any) { res.status(400).json({ error: err.message }); }
});
app.get("/api/college", (_req, res) => res.json(collegeSummary()));
app.get("/api/projects", (_req, res) => {
    const c = cachedProjects();
    res.json(c.projects.length ? c : { scannedAt: null, projects: listProjectFolders().map((name) => ({ name, stack: [], lastCommit: null })) });
});

app.post("/api/chat", async (req, res) => {
    const send = sse(res);
    const files = Array.isArray(req.body?.files) ? req.body.files : [];
    const text = (String(req.body?.text || "").trim() || (files.length ? "Have a look at this." : "")).slice(0, 20000);
    const cid = String(req.body?.conversationId || "default").slice(0, 64);
    if (!text) { send({ type: "error", message: "Say something first." }); return res.end(); }
    // A new message interrupts the one still running in this conversation (and any build or
    // Claude in Chrome task it started), so Jarvis stops and listens.
    const prev = turns.get(cid);
    if (prev) {
        prev.ctl.abort();
        await Promise.race([prev.done, new Promise((r) => setTimeout(r, 3000))]); // let it save where it got to
    }
    const ctl = new AbortController();
    let markDone: () => void = () => {};
    const me = { ctl, done: new Promise<void>((r) => (markDone = r)) };
    turns.set(cid, me);
    res.on("close", () => { if (!res.writableFinished) ctl.abort(); }); // the HUD gave up on this one
    ctl.signal.addEventListener("abort", () => stopBuild());
    const interrupted = typeof req.body?.interrupted === "string" ? req.body.interrupted : undefined;
    try {
        // Fixed-fact questions (time, next deadline, today's calendar...) are answered right here,
        // without Claude, so they cost nothing.
        const t0 = Date.now();
        const quick = files.length || interrupted ? null : await quickAnswer(text, send).catch(() => null);
        if (quick) {
            send({ type: "stats", model: "local", tier: "fast", reason: "instant answer", firstWordMs: 0, totalMs: Date.now() - t0, toolCalls: 0, tokensIn: 0, tokensCached: 0 });
            send({ type: "reply", text: quick });
            logChat(cid, text, quick);
            recordMessage(cid, "user", text); recordMessage(cid, "assistant", quick);
            if (turns.get(cid) === me) turns.delete(cid);
            markDone();
            send({ type: "done" });
            return res.end();
        }
        const reply = config.chatMode === "pro"
            ? await runTurnPro(cid, text, send, files, ctl.signal, interrupted)
            : await runTurn(cid, text, send, files, ctl.signal, interrupted);
        // If this was a brief, check that every clock time Jarvis quoted is in the data it was given.
        const unverified = checkReplyAgainstBrief(reply);
        if (unverified.length) import("./self.ts").then((m) => m.noteFriction("unverified_time", unverified.join(", "))).catch(() => {});
        if (unverified.length) send({ type: "step", id: "verify", text: `Couldn't verify in your data: ${unverified.join(", ")}`, state: "fail" });
        send({ type: "reply", text: unverified.length ? `${reply}\n(Not verified against your data: ${unverified.join(", ")}.)` : reply });
        logChat(cid, text, reply);
    } catch (err: any) {
        if (err instanceof Interrupted || ctl.signal.aborted) { if (turns.get(cid) === me) turns.delete(cid); markDone(); return res.end(); }
        // Speak a short line; the full error goes to the telemetry feed.
        const detail = String(err.error?.error?.message || err.message || "Something went wrong.");
        const message = err.plan ? err.message
            : err.status === 401 ? "My API key isn't working, sir. Check ANTHROPIC_API_KEY in .env."
            : err.status === 429 ? "I'm being rate-limited by the AI service, sir. Give it a minute."
            : err.status === 529 || err.status >= 500 ? "The AI service is having trouble right now, sir. Try again in a moment."
            : err.status ? "That request was rejected by the AI service, sir. The details are in the telemetry feed."
            : detail;
        send({ type: "error", message, detail } as any);
    }
    if (turns.get(cid) === me) turns.delete(cid);
    markDone();
    send({ type: "done" });
    res.end();
});
const turns = new Map<string, { ctl: AbortController; done: Promise<void> }>(); // the turn running in each conversation
app.post("/api/chat/stop", (req, res) => { turns.get(String(req.body?.conversationId || "default"))?.ctl.abort(); stopBuild(); res.json({ ok: true }); });
app.post("/api/chat/reset", (req, res) => { const id = String(req.body?.conversationId || "default"); resetConversation(id); resetProConversation(id); clearHistory(id); res.json({ ok: true }); });

app.post("/api/scan", async (_req, res) => {
    const send = sse(res);
    try { send({ type: "done", ...(await learnProjects(send)) }); }
    catch (err: any) { send({ type: "error", message: err.message }); }
    res.end();
});

app.get("/api/approvals", (_req, res) => res.json(listApprovals()));
app.post("/api/approvals/:id/approve", async (req, res) => {
    // Changing Jarvis's own code, pushing it and restarting happen on the Mac only, never from the phone.
    const card = listApprovals().find((a) => a.id === req.params.id);
    if ((card?.kind === "self" || card?.kind === "selfop") && remoteOn() && String(req.headers.host || "").toLowerCase() === config.remoteHost) return res.status(403).json({ error: "Approve this one on your Mac, not your phone." });
    try { res.json(await approve(req.params.id)); }
    catch (err: any) { res.status(err instanceof StaleError ? 409 : 400).json({ error: err.message }); }
});
app.post("/api/approvals/:id/reject", (req, res) => { rejectApproval(req.params.id); res.json({ ok: true }); });
app.get("/api/actions", (_req, res) => res.json(listActions()));

// Initiative: suggestions Jarvis comes up with on its own.
app.get("/api/suggestions", (_req, res) => res.json(listSuggestions()));
app.post("/api/suggestions/check", async (_req, res) => {
    try { res.json(await checkNow(true)); } catch (err: any) { res.status(500).json({ error: err.message }); }
});
app.post("/api/suggestions/:id/snooze", (req, res) => {
    try { snoozeSuggestion(req.params.id, Number(req.body?.minutes) || 180); res.json({ ok: true }); }
    catch (err: any) { res.status(404).json({ error: err.message }); }
});
// Mac actions: what's allowed, running timers, and the last entries of the audit log.
app.get("/api/mac", async (_req, res) => {
    const m = await import("./mac/index.ts");
    let log: any[] = [];
    try { log = fs.readFileSync(path.join(config.dataDir, "mac-actions.log"), "utf8").trim().split("\n").slice(-20).map((l) => JSON.parse(l)).reverse(); } catch { /* none yet */ }
    res.json({ enabled: config.macActions, apps: m.allowedApps().map((a) => a.name), routines: m.routines().map((r) => ({ name: r.name, steps: r.steps.length })), timers: m.listTimers(), log });
});
// Local recall (no Claude): memory, documents, project READMEs, saved chats.
app.get("/api/search", (req, res) => {
    try { res.json(searchMemory(String(req.query.q || ""), Number(req.query.limit) || 5)); }
    catch (err: any) { res.status(500).json({ error: err.message }); }
});
// Rule-based reminders (no Claude). GET shows the last run; POST runs one now.
app.get("/api/nudges", (_req, res) => res.json({ enabled: config.nudges, everyMinutes: config.nudgeMinutes, lastRun: lastNudgeRun() }));
app.post("/api/nudges/run", async (_req, res) => {
    try { res.json(await runNudges()); } catch (err: any) { res.status(500).json({ error: err.message }); }
});
app.post("/api/suggestions/:id/:status", (req, res) => {
    if (!["done", "dismissed"].includes(req.params.status)) return res.status(404).json({ error: "Unknown." });
    try { markSuggestion(req.params.id, req.params.status as "done" | "dismissed"); res.json({ ok: true }); }
    catch (err: any) { res.status(404).json({ error: err.message }); }
});

// Jarvis's voice (Kokoro, on this Mac). The HUD falls back to the Mac voice if this fails.
app.get("/api/tts/status", (_req, res) => res.json(ttsStatus()));
app.post("/api/tts", async (req, res) => {
    if (!ttsEnabled()) return res.status(503).json({ error: "The AI voice is off (JARVIS_VOICE_ENGINE=mac)." });
    const text = String(req.body?.text || "");
    // While the model is still downloading/loading, say so right away so the HUD uses the Mac voice.
    if (ttsStatus().state !== "ready") { warmUp().catch(() => {}); return res.status(503).json({ error: "The voice is still loading." }); }
    try {
        // If the HUD stops waiting (it moved on, or the reply was interrupted), the clip isn't made at all.
        const gone = new AbortController();
        res.on("close", () => { if (!res.writableEnded) gone.abort(); });
        const wav = await synthesize(text, req.body?.voice ? String(req.body.voice) : undefined, gone.signal);
        res.type("audio/wav").send(wav);
    } catch (err: any) { res.status(503).json({ error: err.message || "The voice isn't ready." }); }
});

// Documents (artifacts). The view is served in a sandbox with no origin, so a page
// can't call Jarvis's API; Markdown documents also can't run scripts.
app.get("/api/documents", (_req, res) => res.json(listDocuments()));
app.get("/api/documents/:id", (req, res) => {
    const d = readDocument(req.params.id);
    d ? res.json(d) : res.status(404).json({ error: "No such document." });
});
app.get("/api/documents/:id/view", (req, res) => {
    const d = readDocument(req.params.id);
    if (!d) return res.status(404).send("No such document.");
    const scripts = d.format === "html" ? " allow-scripts" : "";
    res.setHeader("Content-Security-Policy", `sandbox${scripts} allow-popups allow-popups-to-escape-sandbox allow-modals`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.query.download) res.setHeader("Content-Disposition", `attachment; filename="${d.id}.html"`);
    res.type("html").send(documentPage(d));
});

// Delete a document (it moves to documents/.trash for 30 days). Only the HUD does this; Jarvis has no tool for it.
app.delete("/api/documents/:id", (req, res) => {
    try { const r = deleteDocument(req.params.id); res.json({ ok: true, ...r }); }
    catch (err: any) { res.status(404).json({ ok: false, error: err.message }); }
});

// Bring a document up in a real browser window on the Mac (used when the HUD isn't in front). Mac only.
app.post("/api/documents/:id/open", (req, res) => {
    if (remoteOn() && String(req.headers.host || "").toLowerCase() === config.remoteHost) return res.status(403).json({ ok: false });
    if (!readDocument(req.params.id)) return res.status(404).json({ ok: false });
    if (process.platform !== "darwin") return res.json({ ok: false, reason: "Only works on a Mac." });
    execFile("open", [`http://localhost:${config.port}/api/documents/${encodeURIComponent(req.params.id)}/view`], { timeout: 5000 }, (err) => res.json({ ok: !err }));
});

// The real file: .xlsx / .pptx for spreadsheets and presentations, .html otherwise.
app.get("/api/documents/:id/file", async (req, res) => {
    const d = readDocument(req.params.id);
    if (!d) return res.status(404).send("No such document.");
    try {
        const f = await documentFile(d);
        res.setHeader("Content-Disposition", `attachment; filename="${f.name}"`);
        res.type(f.type).send(f.data);
    } catch (err: any) { res.status(500).send(`Couldn't make the file: ${err.message}`); }
});

// Save a document to Google Drive as a Google Doc (goes through an approval card).
app.post("/api/documents/:id/to-google", (req, res) => {
    const d = readDocument(req.params.id);
    if (!d) return res.status(404).json({ error: "No such document." });
    if (!googleStatus().connected) return res.status(400).json({ error: "Connect Google first." });
    try { res.json(proposeGoogle({ action: "drive_doc", name: d.title, html: d.format === "xlsx" || d.format === "pptx" ? "" : documentPage(d), documentId: d.id, kind: d.format === "xlsx" ? "sheet" : d.format === "pptx" ? "slides" : "doc" }, "you")); }
    catch (err: any) { res.status(400).json({ error: err.message }); }
});

// Google sign-in. The browser goes to Google and comes back to 127.0.0.1.
app.get("/api/google/connect", (_req, res) => {
    try { res.redirect(authUrl()); } catch (err: any) { res.status(400).type("text").send(err.message); }
});
app.get("/api/google/callback", async (req, res) => {
    const page = (msg: string) => res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Jarvis</title><body style="background:#050b12;color:#cfe8ff;font:16px -apple-system,sans-serif;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><p>${msg.replace(/[<>&]/g, "")}</p><p><a style="color:#6cf" href="/">Back to Jarvis</a></p></div>`);
    if (req.query.error) return page(`Google sign-in was cancelled (${req.query.error}).`);
    try { await finishSignIn(String(req.query.code || ""), String(req.query.state || "")); page(`Google is connected${googleStatus().email ? ` as ${googleStatus().email}` : ""}. You can close this tab.`); }
    catch (err: any) { page(err.message); }
});
app.post("/api/google/disconnect", async (_req, res) => { await disconnect(); res.json({ ok: true }); });

// Live permission cards from the Builder (install / delete / push / deploy...).
app.get("/api/gates", (_req, res) => res.json(listGates()));
app.post("/api/gates/:id/:answer", (req, res) => {
    if (!["allow", "deny"].includes(req.params.answer)) return res.status(404).json({ error: "Unknown answer." });
    try { answerGate(req.params.id, req.params.answer === "allow"); res.json({ ok: true }); }
    catch (err: any) { res.status(410).json({ error: err.message }); }
});
// Called by scripts/gate-hook.mjs (Claude Code's pre-tool hook) during a Pro-mode build.
app.post("/api/build/hook", async (req, res) => {
    const { token, tool_name, tool_input } = req.body || {};
    if (typeof token !== "string" || typeof tool_name !== "string") return res.status(400).json({ allow: false, message: "Bad hook call." });
    res.json(await hookDecision(token, tool_name, tool_input));
});
app.post("/api/build/stop", (_req, res) => { stopBuild(); res.json({ ok: true }); });
app.post("/api/actions/:id/undo", async (req, res) => {
    try { res.json(await undo(req.params.id)); }
    catch (err: any) { res.status(err instanceof StaleError ? 409 : 400).json({ error: err.message }); }
});

// "Hey Jarvis" / double clap: bring the Jarvis Dock app to the front (macOS).
/**
 * The Dock app to bring forward: JARVIS_APP_NAME if set, otherwise an app in ~/Applications or
 * /Applications whose name spells Jarvis (dots and case ignored, e.g. "J.A.R.V.I.S..app"),
 * preferring one with "zach" in it. Opening an app needs no extra macOS permission.
 */
export function wakeAppCandidates(): string[] {
    if (process.env.JARVIS_APP_NAME) return [config.appName];
    const found: string[] = [];
    for (const dir of [path.join(os.homedir(), "Applications"), "/Applications"]) {
        try { for (const f of fs.readdirSync(dir)) if (f.endsWith(".app") && /jarvis/i.test(f.replace(/[^a-z]/gi, ""))) found.push(path.join(dir, f)); } catch { /* none */ }
    }
    found.sort((a, b) => Number(/zach/i.test(b)) - Number(/zach/i.test(a)));
    return [...found, config.appName];
}

app.post("/api/wake", async (req, res) => {
    if (req.headers["x-jarvis"] !== "wake") return res.status(403).json({ ok: false });
    if (process.platform !== "darwin") return res.json({ ok: false, reason: "Only works on a Mac." });
    const osa = (script: string) => new Promise<string>((resolve) => execFile("osascript", ["-e", script], { timeout: 8000 }, (err, out, errOut) => resolve(err ? `error: ${String(errOut || err.message)}` : String(out).trim())));
    const problems: string[] = [];
    // 1. The Dock app (Safari "Add to Dock" web app): opening it brings it forward, no permission needed.
    const candidates = wakeAppCandidates();
    for (const appPath of candidates.slice(0, 1)) {
        const opened = await new Promise<boolean>((resolve) => execFile("open", ["-a", appPath], { timeout: 5000 }, (err) => resolve(!err)));
        if (opened) return res.json({ ok: true, via: path.basename(appPath) });
    }
    // 2. A browser tab on Jarvis's address (Safari, Chrome, Brave, Edge).
    const tab = await osa(focusTabScript(config.port));
    if (tab === "ok") return res.json({ ok: true, via: "browser tab" });
    if (tab.startsWith("error")) problems.push(tab);
    // 3. Any window titled "Zach Jarvis" (needs Accessibility permission).
    const win = await osa(focusWindowScript("Zach Jarvis"));
    if (win.startsWith("ok")) return res.json({ ok: true, via: win.slice(3) || "window" });
    if (win.startsWith("error")) problems.push(win);
    const all = problems.join(" ");
    const reason = /-1743|not authori[sz]ed|not allowed/i.test(all)
        ? "macOS won't let me bring my window forward. Fix: System Settings → Privacy & Security → Automation → turn on Safari and System Events for node."
        : `I couldn't find my Dock app (tried ${candidates.map((c) => path.basename(c)).join(", ")}). Set JARVIS_APP_NAME in .env to its full path, e.g. /Users/you/Applications/J.A.R.V.I.S..app.`;
    res.json({ ok: false, reason, detail: all.slice(0, 300) });
});

// AppleScript: raise any app window whose title contains the HUD's title (works for Safari
// "Add to Dock" web apps, including minimised windows).
function focusWindowScript(title: string) {
    return `tell application "System Events"
    repeat with p in (every process whose background only is false)
        try
            repeat with w in (every window of p)
                if name of w contains "${title}" then
                    try
                        if value of attribute "AXMinimized" of w is true then set value of attribute "AXMinimized" of w to false
                    end try
                    set frontmost of p to true
                    perform action "AXRaise" of w
                    return "ok:" & (name of p)
                end if
            end repeat
        end try
    end repeat
end tell
return "none"`;
}

// AppleScript: bring the browser tab showing Jarvis to the front (Chrome-family browsers and Safari).
function focusTabScript(port: number) {
    const match = `(URL of t contains "localhost:${port}" or URL of t contains "127.0.0.1:${port}")`;
    const chromium = ["Google Chrome", "Brave Browser", "Microsoft Edge"].map((b) => `
if application "${b}" is running then
    tell application "${b}"
        repeat with w in windows
            set i to 0
            repeat with t in tabs of w
                set i to i + 1
                if ${match} then
                    set active tab index of w to i
                    set index of w to 1
                    activate
                    return "ok"
                end if
            end repeat
        end repeat
    end tell
end if`).join("\n");
    return `${chromium}
if application "Safari" is running then
    tell application "Safari"
        repeat with w in windows
            repeat with t in tabs of w
                if ${match} then
                    set current tab of w to t
                    set index of w to 1
                    activate
                    return "ok"
                end if
            end repeat
        end repeat
    end tell
end if
return "none"`;
}

// The HUD (built by `npm run build`).
const dist = path.join(ROOT, "app", "dist");
if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
} else {
    app.get("/", (_req, res) => res.type("text").send("Jarvis server is running. Build the HUD with: npm run build"));
}

if (process.env.JARVIS_NO_LISTEN !== "1") {
    app.listen(config.port, config.host, () => {
        console.log(`Jarvis is up on http://localhost:${config.port}`);
        console.log(config.anthropicKey ? `AI: ${config.model}` : "⚠  No ANTHROPIC_API_KEY in .env — chat is off until you add it.");
        console.log(`Projects folder: ${config.projectsDir} (${listProjectFolders().length} projects)`);
        startProactive();
        startNudges();
        startIndex();
        import("./mac/index.ts").then((m) => m.startTimers()).catch((e) => console.log(`Timers failed: ${e.message}`));
        if (ttsEnabled()) warmUp().then(() => console.log("Voice ready (Kokoro)."), (e) => console.log(`Voice: Kokoro didn't load (${e.message}); the Mac voice will be used.`));
    });
}
