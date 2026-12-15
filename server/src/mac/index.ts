// Small things Jarvis can do on the Mac, from a fixed catalog. Claude (or the quick path) can
// only pick an action and fill in typed fields; the server checks them and runs one fixed
// command with an argument list (never a shell string). Opening apps from config/mac-apps.json,
// links, project folders, timers and Spotify/YouTube run straight away. Routines (several steps)
// need an approval card. There is no way here to delete, move or write files, use sudo, kill
// processes, type keys, install anything or download. Everything is logged to data/mac-actions.log.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.ts";
import { projectRoot } from "../projects.ts";
import { notify, putSystemSuggestion } from "../proactive.ts";

export type MacAction =
    | { action: "open_app"; app: string }
    | { action: "open_url"; url: string }
    | { action: "open_project"; folder: string }
    | { action: "set_timer"; minutes: number; label?: string }
    | { action: "set_reminder"; at: string; label: string }
    | { action: "cancel_timer"; id?: string }
    | { action: "list_timers" }
    | { action: "spotify"; command: "play" | "pause" | "next" | "previous" | "search" | "volume"; query?: string; level?: number }
    | { action: "youtube"; query?: string; url?: string };
export const SAFE_ACTIONS = ["open_app", "open_url", "open_project", "set_timer", "set_reminder", "cancel_timer", "list_timers", "spotify", "youtube"] as const;

// ---------- running commands (swappable in tests) ----------
type Runner = (cmd: "open" | "osascript" | "afplay", args: string[]) => Promise<string>;
const realRunner: Runner = (cmd, args) => new Promise((resolve, reject) => {
    if (process.platform !== "darwin") return reject(new Error("Mac actions only work on the Mac."));
    execFile(cmd, args, { timeout: 15000 }, (err, stdout, stderr) => err ? reject(new Error(String(stderr || err.message).trim())) : resolve(String(stdout).trim()));
});
let run: Runner = realRunner;
export const setMacRunner = (r: Runner | null) => { run = r ?? realRunner; };

/** A macOS permission error → one line telling Zach how to fix it. */
export function permissionHint(msg: string, app: string): string | null {
    if (/-1743|not authori[sz]ed to send apple events|not allowed to send keystrokes|errAEEventNotPermitted/i.test(msg)) {
        return `macOS blocked Jarvis from controlling ${app}. Fix: System Settings → Privacy & Security → Automation → turn on ${app} under the app that runs Jarvis (Terminal or node).`;
    }
    if (/-600|isn.t running/i.test(msg)) return `${app} isn't running. Open it once and try again.`;
    if (app === "Spotify" && /-1708|-1728|-2741|doesn.t understand|can.t get/i.test(msg)) return "Your Spotify looks like the web version, which I can't press play or skip on. For that, install the Spotify app from spotify.com/download.";
    if (/unable to find application|can.t find|LSOpenURLsWithRole|-10814/i.test(msg)) return `${app} doesn't seem to be installed on this Mac.`;
    return null;
}

// ---------- config files (Zach can edit these) ----------
const readJson = (f: string) => { try { return JSON.parse(fs.readFileSync(path.join(config.configDir, f), "utf8")); } catch { return null; } };
export function allowedApps(): { name: string; aliases: string[] }[] {
    return (readJson("mac-apps.json")?.apps || []).filter((a: any) => typeof a?.name === "string" && /^[\w .&+-]{1,60}$/.test(a.name)).map((a: any) => ({ name: a.name, aliases: (a.aliases || []).map((x: any) => String(x).toLowerCase()) }));
}
export function findApp(name: string) {
    const n = String(name || "").toLowerCase().replace(/\.app$/, "").trim();
    return allowedApps().find((a) => a.name.toLowerCase() === n || a.aliases.includes(n)) || null;
}
export interface Routine { name: string; aliases: string[]; steps: MacAction[] }
export function routines(): Routine[] {
    return (readJson("routines.json")?.routines || []).filter((r: any) => r?.name && Array.isArray(r.steps))
        .map((r: any) => ({ name: String(r.name), aliases: (r.aliases || []).map((x: any) => String(x).toLowerCase()), steps: r.steps }));
}
export function findRoutine(name: string) {
    const n = String(name || "").toLowerCase().replace(/\b(my|the|routine)\b/g, " ").replace(/\s+/g, " ").trim();
    return routines().find((r) => r.name.toLowerCase() === n || r.aliases.includes(n) || r.aliases.includes(`${n} routine`)) || null;
}

// ---------- checking an action before it runs ----------
export function validate(a: any): MacAction {
    if (!a || typeof a !== "object") throw new Error("No action given.");
    if (!(SAFE_ACTIONS as readonly string[]).includes(a.action)) throw new Error(`“${a.action}” isn't something I can do on your Mac. I can: ${SAFE_ACTIONS.join(", ")}, or run a routine.`);
    switch (a.action) {
        case "open_app": {
            const app = findApp(a.app);
            if (!app) throw new Error(`“${a.app}” isn't on my list of apps. Allowed: ${allowedApps().map((x) => x.name).join(", ")}. You can add it in config/mac-apps.json.`);
            return { action: "open_app", app: app.name };
        }
        case "open_url": {
            let u: URL; try { u = new URL(String(a.url)); } catch { throw new Error("That isn't a valid link."); }
            if (!/^https?:$/.test(u.protocol)) throw new Error("Only http and https links.");
            return { action: "open_url", url: u.toString() };
        }
        case "open_project": { projectRoot(String(a.folder)); return { action: "open_project", folder: String(a.folder) }; }
        case "set_timer": {
            const m = Number(a.minutes);
            if (!(m > 0 && m <= 24 * 60)) throw new Error("Timers go from 1 minute to 24 hours.");
            return { action: "set_timer", minutes: m, label: String(a.label || `${m} minute timer`).slice(0, 120) };
        }
        case "set_reminder": {
            const at = reminderTime(String(a.at));
            if (!at) throw new Error("Give the time like 17:30, 5:30pm or 2026-11-20T17:30.");
            return { action: "set_reminder", at: at.toISOString(), label: String(a.label || "Reminder").slice(0, 120) };
        }
        case "cancel_timer": return { action: "cancel_timer", id: a.id ? String(a.id) : undefined };
        case "list_timers": return { action: "list_timers" };
        case "spotify": {
            if (!["play", "pause", "next", "previous", "search", "volume"].includes(a.command)) throw new Error("Spotify commands: play, pause, next, previous, search, volume.");
            if (a.command === "search" && !String(a.query || "").trim()) throw new Error("What should I search Spotify for?");
            const level = a.command === "volume" ? Math.max(0, Math.min(100, Math.round(Number(a.level)))) : undefined;
            if (a.command === "volume" && Number.isNaN(level)) throw new Error("Volume is 0 to 100.");
            return { action: "spotify", command: a.command, query: a.query ? String(a.query).slice(0, 120) : undefined, level };
        }
        case "youtube": {
            if (a.url) {
                const u = new URL(String(a.url));
                if (!/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)$/.test(u.hostname) || u.protocol !== "https:") throw new Error("Only youtube.com links.");
                return { action: "youtube", url: u.toString() };
            }
            if (!String(a.query || "").trim()) throw new Error("What should I look up on YouTube?");
            return { action: "youtube", query: String(a.query).slice(0, 120) };
        }
    }
    throw new Error("Unknown action.");
}

export function reminderTime(s: string, now = new Date()): Date | null {
    const t = s.trim().toLowerCase();
    if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/.test(t)) { const d = new Date(s); return isNaN(+d) || d <= now ? null : d; }
    const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
    if (!m || (!m[2] && !m[3])) return null;
    let h = Number(m[1]); const min = Number(m[2] || 0);
    if (m[3] === "pm" && h < 12) h += 12; if (m[3] === "am" && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    const d = new Date(now); d.setHours(h, min, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
}

// ---------- timers (they survive a restart) ----------
interface Timer { id: string; label: string; fireAt: string; fired?: boolean }
const TIMERS = () => path.join(config.dataDir, "timers.json");
const loadTimers = (): Timer[] => { try { return JSON.parse(fs.readFileSync(TIMERS(), "utf8")); } catch { return []; } };
const saveTimers = (t: Timer[]) => fs.writeFileSync(TIMERS(), JSON.stringify(t.filter((x) => !x.fired || Date.now() - new Date(x.fireAt).getTime() < 86400000), null, 2));
const handles = new Map<string, NodeJS.Timeout>();
function arm(t: Timer) {
    const ms = Math.max(0, new Date(t.fireAt).getTime() - Date.now());
    if (ms > 2 ** 31 - 1) return;
    handles.set(t.id, setTimeout(() => fire(t.id), ms));
}
function fire(id: string, late = false) {
    handles.delete(id);
    const all = loadTimers(); const t = all.find((x) => x.id === id);
    if (!t || t.fired) return;
    t.fired = true; saveTimers(all);
    const title = `⏰ ${t.label}`;
    notify(title, late ? "This went off while Jarvis was closed." : "Time's up.");
    run("afplay", ["/System/Library/Sounds/Glass.aiff"]).catch(() => {});
    putSystemSuggestion({ key: `timer-${t.id}`, title, detail: late ? "This went off while Jarvis was closed." : "Time's up, sir.", action: null, urgency: "now", source: "timer" });
}
export function startTimers() {
    for (const t of loadTimers()) {
        if (t.fired) continue;
        if (new Date(t.fireAt).getTime() <= Date.now()) fire(t.id, true); else arm(t);
    }
}
export const listTimers = () => loadTimers().filter((t) => !t.fired).map((t) => ({ id: t.id, label: t.label, fireAt: t.fireAt, minutesLeft: Math.max(0, Math.round((new Date(t.fireAt).getTime() - Date.now()) / 60000)) }));
function addTimer(label: string, fireAt: Date) {
    const t: Timer = { id: crypto.randomUUID().slice(0, 6), label, fireAt: fireAt.toISOString() };
    saveTimers([...loadTimers(), t]); arm(t);
    return t;
}

// ---------- the audit log ----------
function audit(a: MacAction | { action: string }, result: string, ok: boolean, via: string) {
    if (!ok) import("../self.ts").then((m) => m.noteFriction("mac_failed", `${(a as any).action}: ${result}`)).catch(() => {});
    try { fs.appendFileSync(path.join(config.dataDir, "mac-actions.log"), JSON.stringify({ at: new Date().toISOString(), via, ok, ...a, result: result.slice(0, 200) }) + "\n"); } catch { /* ignore */ }
}

const osa = (app: string, line: string) => run("osascript", ["-e", `tell application "${app}" to ${line}`]);

/** Run one checked action. Returns a short sentence for Jarvis to say. */
export async function runMacAction(input: any, via = "chat"): Promise<string> {
    if (!config.macActions) throw new Error("Mac actions are turned off (JARVIS_MAC_ACTIONS=off).");
    let a: MacAction;
    try { a = validate(input); } catch (e: any) { audit({ action: String(input?.action) }, e.message, false, via); throw e; }
    const appOf = a.action === "spotify" ? "Spotify" : a.action === "open_app" ? a.app : a.action === "youtube" ? "your browser" : "Finder";
    try {
        let out: string;
        switch (a.action) {
            case "open_app": await run("open", ["-a", a.app]); out = `Opened ${a.app}.`; break;
            case "open_url": await run("open", [a.url]); out = `Opened ${new URL(a.url).hostname}.`; break;
            case "open_project": await run("open", ["-a", findApp("vs code")?.name || "Visual Studio Code", projectRoot(a.folder)]); out = `Opened ${a.folder} in VS Code.`; break;
            case "set_timer": { const t = addTimer(a.label!, new Date(Date.now() + a.minutes * 60000)); out = `Timer set: ${a.minutes} minute${a.minutes === 1 ? "" : "s"} (${t.label}).`; break; }
            case "set_reminder": { const at = new Date(a.at); addTimer(a.label, at); out = `I'll remind you at ${at.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}: ${a.label}.`; break; }
            case "list_timers": { const l = listTimers(); out = l.length ? l.map((t) => `${t.label} (${t.minutesLeft} min left, id ${t.id})`).join("; ") : "No timers running."; break; }
            case "cancel_timer": {
                const all = loadTimers(); const open = all.filter((t) => !t.fired);
                const t = a.id ? open.find((x) => x.id === a.id) : open.sort((x, y) => x.fireAt.localeCompare(y.fireAt))[0];
                if (!t) { out = "No timer to cancel."; break; }
                t.fired = true; saveTimers(all); clearTimeout(handles.get(t.id)); handles.delete(t.id);
                out = `Cancelled: ${t.label}.`; break;
            }
            case "spotify": {
                if (a.command === "search") {
                    // The Spotify app if it's installed; otherwise Spotify on the web.
                    try { await run("open", [`spotify:search:${encodeURIComponent(a.query!)}`]); }
                    catch { await run("open", [`https://open.spotify.com/search/${encodeURIComponent(a.query!)}`]); }
                    out = `Searching Spotify for “${a.query}”; tap play on the one you want.`;
                }
                else if (a.command === "volume") { await osa("Spotify", `set sound volume to ${a.level}`); out = `Spotify volume ${a.level}.`; }
                else { await osa("Spotify", { play: "play", pause: "pause", next: "next track", previous: "previous track" }[a.command]); out = { play: "Playing.", pause: "Paused.", next: "Next track.", previous: "Previous track." }[a.command]; }
                break;
            }
            case "youtube": {
                const url = a.url || `https://www.youtube.com/results?search_query=${encodeURIComponent(a.query!)}`;
                await run("open", [url]); out = a.url ? "Playing it on YouTube." : `YouTube results for “${a.query}”.`; break;
            }
        }
        audit(a, out, true, via);
        return out;
    } catch (e: any) {
        const msg = permissionHint(e.message, appOf) || e.message;
        audit(a, msg, false, via);
        throw new Error(msg);
    }
}

/** Steps of a routine, checked (only catalog actions; no routines inside routines). */
export function routineSteps(name: string): { routine: Routine; steps: MacAction[] } {
    const r = findRoutine(name);
    if (!r) throw new Error(`No routine called “${name}”. Routines: ${routines().map((x) => x.name).join(", ") || "none yet (add them in config/routines.json)"}.`);
    return { routine: r, steps: r.steps.map(validate) };
}
export function describeStep(a: MacAction): string {
    switch (a.action) {
        case "open_app": return `Open ${a.app}`;
        case "open_url": return `Open ${a.url}`;
        case "open_project": return `Open ${a.folder} in VS Code`;
        case "set_timer": return `Start a ${a.minutes}-minute timer (${a.label})`;
        case "set_reminder": return `Remind you at ${a.at}: ${a.label}`;
        case "spotify": return a.command === "search" ? `Search Spotify for “${a.query}”` : `Spotify: ${a.command}${a.level !== undefined ? ` ${a.level}` : ""}`;
        case "youtube": return a.url ? `Open ${a.url}` : `Search YouTube for “${a.query}”`;
        default: return a.action;
    }
}
export async function runRoutine(steps: MacAction[]): Promise<string[]> {
    const out: string[] = [];
    for (const s of steps) {
        try { out.push(await runMacAction(s, "routine")); } catch (e: any) { out.push(`Couldn't: ${describeStep(s)} (${e.message})`); }
    }
    return out;
}
