// Settings, read from the environment and the .env file in the repo root.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadDotEnv(file: string) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!m || line.trim().startsWith("#")) continue;
        const value = m[2].replace(/^["']|["']$/g, "");
        if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
}
loadDotEnv(path.join(ROOT, ".env"));

function expandHome(p: string) {
    return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

export const config = {
    port: Number(process.env.PORT) || 4545,
    host: "127.0.0.1", // this Mac only
    anthropicKey: process.env.ANTHROPIC_API_KEY || "",
    // "pro" (default): Jarvis thinks on your Claude plan through the Agent SDK (no API bill).
    // "api": per-message billing to ANTHROPIC_API_KEY (the router, models and effort below apply).
    chatMode: (process.env.JARVIS_CHAT_MODE || "pro").toLowerCase() === "api" ? "api" : "pro",
    model: process.env.JARVIS_MODEL || "claude-opus-5-5",            // the "smart" model
    // Jarvis picks a model per message: fast for small talk, standard for most things,
    // smart (above) for planning, code, files and anything tricky. JARVIS_ROUTER=off = always smart.
    modelFast: process.env.JARVIS_MODEL_FAST || "claude-haiku-5-5",
    modelStandard: process.env.JARVIS_MODEL_STANDARD || "claude-sonnet-5-5",
    router: (process.env.JARVIS_ROUTER || "on").toLowerCase() !== "off",
    githubToken: process.env.GITHUB_TOKEN || "",
    githubUser: process.env.GITHUB_USER || "zachcarino03",
    // Zach's files (read-only): his home folder, minus hidden folders, ~/Library and secrets.
    filesRoot: path.resolve(expandHome(process.env.JARVIS_FILES_ROOT || "~")),
    projectsDir: path.resolve(expandHome(process.env.PROJECTS_DIR || "~/Documents/VScode Projects")),
    appName: process.env.JARVIS_APP_NAME || "Zach Jarvis",
    // Phone access over Tailscale: the Mac's Tailscale address (e.g. zachs-macbook.tail1234.ts.net,
    // served with `tailscale serve`) and the passcode the phone must enter. Both are needed.
    remoteHost: (process.env.JARVIS_REMOTE_HOST || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
    passcode: process.env.JARVIS_PASSCODE || "",
    // Initiative: check for things worth mentioning every N minutes, outside quiet hours.
    proactive: (process.env.JARVIS_PROACTIVE || "on").toLowerCase() !== "off",
    proactiveMinutes: Math.max(15, Number(process.env.JARVIS_PROACTIVE_MINUTES) || 90),
    quietStart: Number(process.env.JARVIS_QUIET_START ?? 23), // no checks from 23:00...
    quietEnd: Number(process.env.JARVIS_QUIET_END ?? 7),      // ...until 07:00
    // Rule-based reminders (no Claude): deadline countdowns, calendar heads-ups, clashes,
    // open items, email replies. Checked every few minutes; at most N Mac notifications an hour.
    nudges: (process.env.JARVIS_NUDGES || "on").toLowerCase() !== "off",
    nudgeMinutes: Math.max(2, Number(process.env.JARVIS_NUDGE_MINUTES) || 10),
    nudgesPerHour: Math.max(0, Number(process.env.JARVIS_NUDGES_PER_HOUR ?? 3)),
    // Small Mac actions (open apps, timers, Spotify, routines) from a fixed list.
    macActions: (process.env.JARVIS_MAC_ACTIONS || "on").toLowerCase() !== "off",
    configDir: path.resolve(process.env.JARVIS_CONFIG_DIR || path.join(ROOT, "config")),
    // The repo Jarvis may propose changes to (its own). Changes happen in a separate copy on a new branch.
    selfRepo: path.resolve(process.env.JARVIS_SELF_REPO || ROOT),
    // Watching email threads (embassy, admissions) for replies, without Claude.
    emailTracking: (process.env.JARVIS_EMAIL_TRACKING || "on").toLowerCase() !== "off",
    // Local search over memory, documents, project READMEs and saved chats (SQLite, no Claude).
    memoryIndex: (process.env.JARVIS_MEMORY_INDEX || "on").toLowerCase() !== "off",
    chatLog: (process.env.JARVIS_CHAT_LOG || "on").toLowerCase() !== "off",
    // How many recent messages (Zach's and Jarvis's, with the tool calls between) Jarvis gets back when
    // a fresh session starts, and the most characters of that it may add. 0 = off.
    historyMessages: Math.max(0, Number(process.env.JARVIS_HISTORY_MESSAGES ?? 20) || 0),
    historyChars: Math.max(1000, Number(process.env.JARVIS_HISTORY_CHARS) || 6000),
    // Jarvis's browser: Google Chrome by default; JARVIS_BROWSER_PATH for another Chromium.
    browserPath: process.env.JARVIS_BROWSER_PATH || "",
    browserHeadless: process.env.JARVIS_BROWSER_HEADLESS === "1", // tests only
    browserAllowLocal: process.env.JARVIS_BROWSER_ALLOW_LOCAL === "1", // tests only: lets it open a local test page
    // Voice: "kokoro" (free AI voice on this Mac) or "mac" (the browser/Mac voice).
    voiceEngine: (process.env.JARVIS_VOICE_ENGINE || "kokoro").toLowerCase(),
    voice: process.env.JARVIS_VOICE || "bm_george",
    // Google sign-in (an OAuth "Desktop app" client from Google Cloud; see README).
    googleClientId: process.env.GOOGLE_CLIENT_ID || "",
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    // Most a single build task may spend on the API before it stops (US dollars).
    buildBudgetUsd: Number(process.env.JARVIS_BUILD_BUDGET_USD) || 5,
    // "pro" (default): builds run through Claude Code on this Mac with your Claude plan.
    // "api": builds use the Agent SDK billed to ANTHROPIC_API_KEY.
    buildMode: (process.env.JARVIS_BUILD_MODE || "pro").toLowerCase(),
    buildModel: process.env.JARVIS_BUILD_MODEL || "", // Pro mode: blank = Claude Code's default
    claudePath: process.env.CLAUDE_PATH || "",
    // Overridable so tests run against temporary folders, never the real memory.
    memoryDir: path.resolve(process.env.JARVIS_MEMORY_DIR || path.join(ROOT, "memory")),
    dataDir: path.resolve(process.env.JARVIS_DATA_DIR || path.join(ROOT, "data")),
    documentsDir: path.resolve(process.env.JARVIS_DOCUMENTS_DIR || path.join(ROOT, "documents"))
};

fs.mkdirSync(config.dataDir, { recursive: true });
