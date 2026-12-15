// Jarvis on Zach's Claude plan (no API bill). Anthropic's help centre: when you're signed in
// with your Claude plan, the Claude Agent SDK and `claude -p` draw from your subscription
// limits. So the chat runs through the Agent SDK with Claude Code's own login, and Jarvis's
// tools are handed to it as an in-process MCP server. Same Claude, same tools, $0 per message;
// the plan's usage limits apply (shared with claude.ai, Claude Code and Claude in Chrome).
import fs from "node:fs";
import path from "node:path";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { config } from "./config.ts";
import { listApprovals } from "./approvals.ts";
import { memoryContext } from "./memory.ts";
import { systemPrompt } from "./prompts.ts";
import { logUsage, noteRateLimit } from "./usage.ts";
import { historyBlock, recordMessage, setConversation } from "./history.ts";
import { looksLikeCantDo, noteFriction } from "./self.ts";
import { LABEL, TOOLS, attachmentBlocks, Interrupted, nowText, runTool, today, type Attachment, type JarvisEvent, type Tier } from "./agent.ts";

type Emit = (e: JarvisEvent) => void;
// Conversation -> Claude session, so follow-ups remember. On the plan, every message re-reads the
// whole session, so a session is kept for a few turns only (or until a pause), then a fresh one
// starts with a one-line recap; memory carries what matters long-term.
const sessions = new Map<string, { id: string; turns: number; lastAt: number; recap: string; groups: Set<string> }>();
const SESSION_TURNS = 4, SESSION_IDLE_MS = 30 * 60_000;

// ---------- only the tools a message needs ----------
// Every request carries the definitions of the tools offered, so offering all ~45 on every
// message costs a lot of the plan's limit. Core tools are always there; the rest come in groups
// when the message is about them, and stay for the rest of that session.
const GROUPS: Record<string, string[]> = {
    google: ["gmail_search", "gmail_read", "email_watch", "check_inbox", "propose_email", "calendar_events", "propose_calendar_event", "propose_calendar_change", "drive_search", "drive_read", "save_document_to_drive"],
    code: ["list_projects", "project_overview", "read_project_file", "search_project", "github_repos", "github_repo", "build_in_project"],
    office: ["create_spreadsheet", "create_presentation"],
    mac: ["mac_action", "start_routine"],
    self: ["read_self_notes", "suggest_self_improvement", "build_self_improvement", "propose_self_push_restart"],
    browser: ["use_claude_in_chrome", "browser_open", "browser_read", "browser_click", "browser_type", "browser_scroll", "browser_back", "browser_screenshot", "browser_tabs", "browser_switch_tab"]
};
const NEEDS: Record<string, RegExp> = {
    google: /e-?mails?|gmail|inbox|mail|repl(y|ied)|send|draft|calendar|events?|schedule|meeting|appointment|class(es)?|tomorrow|today|tonight|this week|next week|remind|drive|google|docs?\b|embassy|admissions?|wrote back|heard back/i,
    code: /projects?|code|coding|repo|github|build|app\b|apps\b|bug|fix|deploy|commit|feature|website|portfolio|verova|vibewright|jarvis/i,
    self: /\b(improv\w*|smarter|upgrade|yourself|your own (code|codebase)|self[- ]?(improv|updat)\w*|how (can|could|would) you (be|get) better|what should you (change|add))\b|approved (improvement|proposal)|build the (approved|improvement)|restart (jarvis|yourself)|push (your|the|my) (changes|improvement|update)s?/i,
    mac: /\b(open|launch|start|timer|remind(er)?|alarm|spotify|youtube|music|song|playlist|play|pause|skip|next track|volume|routine|vs ?code)\b/i,
    office: /spreadsheet|excel|sheets?\b|table|budget|tracker|slides?|presentation|deck|powerpoint|pptx|xlsx|keynote/i,
    browser: /browser|chrome|website|web ?site|\bsite\b|portal|canva|online|log ?in|classroom|\.(com|org|edu|de|ie|ph|net)\b|go to|fill (in|out)|form\b|book|order|sign up/i
};
export function toolGroupsFor(text: string, previous: Set<string> = new Set()): Set<string> {
    const g = new Set(previous);
    for (const [name, re] of Object.entries(NEEDS)) if (re.test(text)) g.add(name);
    return g;
}

export function resetProConversation(id: string) { sessions.delete(id); }

/** No API key in the environment, so the SDK uses Claude Code's own login (the Claude plan). */
function planEnv(extra: Record<string, string> = {}) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GITHUB_TOKEN"].includes(k)) env[k] = v;
    // Jarvis's Claude session must see only Jarvis's own tools. Without these, it also loads every
    // connector on the Claude account (Gmail, Drive, Higgsfield, ...) and Claude's bundled skills:
    // hundreds of tool definitions re-read on every step, which is most of what a message cost.
    return { ...env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1", ...extra };
}
/** Options that keep a Jarvis session lean (only the servers and tools passed in, no skills or plugins). */
export const LEAN: Record<string, unknown> = {
    strictMcpConfig: true,
    skills: [],
    settings: { disableClaudeAiConnectors: true, disableBundledSkills: true }
};
const MODEL: Record<Tier, string> = { fast: "haiku", standard: "sonnet", smart: "opus" };

/** Pick a model without spending a request on it. */
export function localTier(text: string, hasFiles: boolean): { tier: Tier; reason: string } {
    if (hasFiles) return { tier: "smart", reason: "files attached" };
    if (/\b(think (hard|carefully|deeply)|use opus|be thorough|deep dive)\b/i.test(text)) return { tier: "smart", reason: "you asked" };
    if (/^\s*(hi|hey|hello|yo|thanks|thank you|thx|ok(ay)?|cool|nice|great|good (morning|afternoon|evening|night)|stop|never ?mind|what('?s| is) (the )?(time|date|day)|what time|what day)\b[\s\S]{0,30}$/i.test(text)) return { tier: "fast", reason: "quick" };
    // Opus uses the plan's limit several times faster, so it's only for files and "think hard".
    return { tier: "standard", reason: "default" };
}

/** Turn a tool's result into MCP content (text, or an image for the browser screenshot). */
function toContent(out: any) {
    if (out && Array.isArray(out.__blocks)) {
        return out.__blocks.map((b: any) => (b.type === "image" ? { type: "image", data: b.source.data, mimeType: b.source.media_type } : { type: "text", text: String(b.text ?? "") }));
    }
    const text = JSON.stringify(out ?? null);
    return [{ type: "text", text: text.length > 16000 ? text.slice(0, 16000) + " …(cut short to save your plan's usage; ask for a specific part if you need more)" : text }];
}

let currentEmit: Emit = () => {};
let stepNo = 0;
let toolCalls = 0;
const grouped = new Set(Object.values(GROUPS).flat());
/** The tools offered on this message: core ones plus the groups it needs. */
const activeTools = (groups: Set<string>) => {
    const on = new Set(Object.entries(GROUPS).filter(([n]) => groups.has(n)).flatMap(([, t]) => t));
    return TOOLS.filter((t: any) => t.input_schema && (!grouped.has(t.name) || on.has(t.name)));
};
function jarvisServer(groups: Set<string>) {
    const custom = activeTools(groups);
    return createSdkMcpServer({
        name: "jarvis", version: "1.0.0",
        tools: custom.map((t: any) => tool(t.name, t.description, (z.fromJSONSchema(t.input_schema) as any).shape ?? {}, async (args: any) => {
            const sid = `p${++stepNo}`, label = (LABEL[t.name] || (() => t.name))(args);
            toolCalls++;
            currentEmit({ type: "step", id: sid, text: label, state: "run" });
            try {
                const out = await runTool(t.name, args, currentEmit);
                currentEmit({ type: "step", id: sid, text: label, state: /^propose_|^save_document_to_drive$/.test(t.name) ? "wait" : "done" });
                return { content: toContent(out) } as any;
            } catch (err: any) {
                noteFriction("tool_error", `${t.name}: ${err.message || err}`);
                currentEmit({ type: "step", id: sid, text: String(err.message || err), state: "fail" });
                return { content: [{ type: "text", text: String(err.message || err) }], isError: true } as any;
            }
        }))
    });
}

function limitMessage(text: string) {
    return /usage limit|rate limit|limit reached|resets|out of (usage|messages)/i.test(text)
        ? "You've reached your Claude plan's usage limit, sir. I'll be able to think again when it resets." : null;
}

/** One chat turn on the Claude plan. Same events as the API version, so the HUD doesn't care. */
export async function runTurnPro(conversationId: string, text: string, emit: Emit, files: Attachment[] = [], signal?: AbortSignal, interrupted?: string, extraEnv?: Record<string, string>): Promise<string> {
    const blocks = attachmentBlocks(files);
    const route = localTier(text, blocks.length > 0);
    const model = MODEL[route.tier];
    const started = Date.now();
    let firstWordMs: number | null = null;
    currentEmit = emit; toolCalls = 0;

    const pending = listApprovals();
    let userText = `[Now: ${nowText()}]\nZach: ${text}`;
    if (interrupted) userText = `[Now: ${nowText()}]\nZach: (I interrupted you while you were working on: ${interrupted.slice(0, 1500)}. Stop that and listen to this. If I want you to carry on, continue where you left off: builds and Claude in Chrome tasks can continue with continue_last=true.)\n${text}`;
    let session = sessions.get(conversationId);
    let recapText = "";
    if (session && (session.turns >= SESSION_TURNS || Date.now() - session.lastAt > SESSION_IDLE_MS)) {
        recapText = session.recap;
        sessions.delete(conversationId);
        session = undefined;
    }
    setConversation(conversationId);
    if (!session) {
        // A fresh session forgets everything, so it gets its recent history (cut short) up front;
        // a live session already holds its own, so nothing is added then.
        const earlier = historyBlock(conversationId);
        if (earlier) userText = `${earlier}\n${userText}`;
        else if (recapText) userText = `(Recap of our last exchange: ${recapText})\n${userText}`; // history is off or empty
    }
    recordMessage(conversationId, "user", text);
    const content = [...blocks, { type: "text", text: blocks.length ? `${userText}\n\n(Zach attached ${files.map((f) => f.name).join(", ")}.)` : userText }];
    async function* prompt() { yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" } as any; }

    const cwd = path.join(config.dataDir, "chat");
    fs.mkdirSync(cwd, { recursive: true });
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    signal?.addEventListener("abort", onAbort);
    emit({ type: "step", id: "p0", text: `Thinking it over · ${model[0].toUpperCase()}${model.slice(1)} (your Claude plan)`, state: "run" });

    let reply = "", failure: string | null = null, tokensIn = 0, tokensCached = 0, tokensOut = 0;
    const groups = toolGroupsFor(text, session?.groups);
    if (blocks.length) { groups.add("files"); groups.add("google"); } // a timetable photo -> calendar
    const system = `${systemPrompt(today(), groups)}\n\n<memory>${memoryContext(18000)}</memory>${pending.length ? `\n(${pending.length} memory change(s) are waiting for Zach's approval.)` : ""}`;
    const allowed = new Set([...activeTools(groups).map((t: any) => `mcp__jarvis__${t.name}`), "WebSearch", "WebFetch"]);
    emit({ type: "step", id: "p-tools", text: `Tools: core${[...groups].map((g) => ` + ${g}`).join("")}`, state: "done" });
    try {
        const q = query({
            prompt: prompt(),
            options: {
                model, cwd,
                systemPrompt: system,
                mcpServers: { jarvis: jarvisServer(groups) as any },
                tools: ["WebSearch", "WebFetch"],           // the only built-in tools: no files, terminal or editing in chat
                allowedTools: [...allowed],                 // Jarvis's own tools (their approval cards still apply)
                effort: route.tier === "smart" || /\b(brief|weekly review)\b/i.test(text) ? "medium" : "low", // a little more care for the brief and the weekly review
                settingSources: [],
                ...LEAN,
                includePartialMessages: true,
                maxTurns: 30,
                abortController: abort,
                env: planEnv(extraEnv),
                ...(session ? { resume: session.id } : {})
            }
        });
        for await (const m of q as AsyncIterable<any>) {
            if (m.type === "system" && m.subtype === "init") {
                // Shows in data/server.log: if this ever lists servers other than "jarvis", something is loading extra tools again.
                console.log(`Chat session: ${(m.tools || []).length} tools, MCP servers: ${(m.mcp_servers || []).map((s: any) => s.name).join(", ") || "none"}`);
            }
            if (m.session_id && (!session || session.id !== m.session_id)) {
                session = { id: m.session_id, turns: session?.turns ?? 0, lastAt: Date.now(), recap: "", groups: new Set(groups) };
                sessions.set(conversationId, session);
            }
            if (m.type === "stream_event") {
                const ev = m.event;
                if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") {
                    if (firstWordMs === null) { firstWordMs = Date.now() - started; emit({ type: "step", id: "p0", text: "Understood", state: "done" }); }
                    emit({ type: "delta", text: ev.delta.text });
                } else if (ev?.type === "message_stop") emit({ type: "delta_end" });
            } else if (m.type === "assistant") {
                for (const b of m.message?.content ?? []) {
                    if (b.type === "server_tool_use" || (b.type === "tool_use" && (b.name === "WebSearch" || b.name === "WebFetch"))) {
                        emit({ type: "step", id: `pw-${b.id}`, text: b.input?.query ? `Searching the web: “${b.input.query}”` : `Reading ${b.input?.url ?? "a page"}`, state: "done" });
                    }
                }
            } else if (m.type === "rate_limit_event") {
                noteRateLimit(m.rate_limit_info);
            } else if (m.type === "result") {
                const u = m.usage || {};
                logUsage({ kind: "chat", model, tokensIn: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), tokensCached: u.cache_read_input_tokens || 0, tokensOut: u.output_tokens || 0, apiUsd: m.total_cost_usd || 0 });
                tokensIn = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
                tokensCached = u.cache_read_input_tokens || 0; tokensOut = u.output_tokens || 0;
                if (m.subtype === "success" && !m.is_error) reply = String(m.result || "").trim();
                else failure = limitMessage(String(m.result || "")) || `I couldn't finish that: ${String(m.result || m.subtype).slice(0, 200)}`;
            }
        }
    } catch (err: any) {
        if (signal?.aborted) throw new Interrupted();
        failure = limitMessage(String(err.message)) || (/log ?in|authenticat|credential/i.test(String(err.message))
            ? "I'm not signed in to your Claude plan, sir. Open Terminal, run claude, and log in with your Claude account."
            : `Something went wrong: ${String(err.message).split("\n")[0].slice(0, 200)}`);
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) throw new Interrupted();
    emit({ type: "stats", model: `claude-${model} (plan)`, tier: route.tier, reason: route.reason, firstWordMs, totalMs: Date.now() - started, toolCalls, tokensIn, tokensCached, tokensOut } as any);
    if (session) { session.groups = groups; session.turns++; session.lastAt = Date.now(); session.recap = `Zach said “${text.slice(0, 200)}”; I replied “${reply.slice(0, 300)}”`; }
    if (reply) { recordMessage(conversationId, "assistant", reply); if (looksLikeCantDo(reply)) noteFriction("cant_do", text); }
    if (Date.now() - started > 45_000) noteFriction("slow", `${Math.round((Date.now() - started) / 1000)}s for: ${text.slice(0, 80)}`);
    if (tokensIn > 150_000) noteFriction("heavy", `${Math.round(tokensIn / 1000)}K tokens in for: ${text.slice(0, 80)}`);
    if (failure) throw Object.assign(new Error(failure), { plan: true });
    return reply || "I'm not sure what to add to that.";
}

/** A single question with no tools (background checks, project notes), on the Claude plan. */
export async function askPlan(system: string, prompt: string, model: "haiku" | "sonnet" | "opus" = "haiku", extraEnv?: Record<string, string>): Promise<string> {
    const cwd = path.join(config.dataDir, "chat");
    fs.mkdirSync(cwd, { recursive: true });
    let out = "";
    for await (const m of query({ prompt, options: { model, cwd, systemPrompt: system, tools: [], settingSources: [], ...LEAN, maxTurns: 1, env: planEnv(extraEnv), persistSession: false } as any }) as AsyncIterable<any>) {
        if (m.type === "rate_limit_event") noteRateLimit(m.rate_limit_info);
        if (m.type === "result") {
            const u = m.usage || {};
            logUsage({ kind: "background", model, tokensIn: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), tokensCached: u.cache_read_input_tokens || 0, tokensOut: u.output_tokens || 0, apiUsd: m.total_cost_usd || 0 });
            if (m.subtype === "success" && !m.is_error) out = String(m.result || "");
            else throw new Error(limitMessage(String(m.result || "")) || String(m.result || m.subtype));
        }
    }
    return out;
}
