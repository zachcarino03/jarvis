// What Jarvis uses of Zach's Claude plan. Two sources:
//  1. Jarvis's own log: every chat turn, background check and build is written to
//     data/usage.jsonl (model, tokens, and what it would have cost on the API, for comparison).
//  2. The plan itself: Claude Code's /usage numbers (5-hour and weekly % used, reset times),
//     asked through the Agent SDK. That call is marked experimental by Anthropic, so if it
//     fails Jarvis falls back to the last limit warning it saw, and says so.
// Asking about usage uses no Claude at all.
import fs from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { config } from "./config.ts";

export interface UsageEntry { at: string; kind: "chat" | "background" | "build" | "chrome"; model: string; tokensIn: number; tokensCached: number; tokensOut: number; apiUsd: number }
const FILE = () => path.join(config.dataDir, "usage.jsonl");

export function logUsage(e: Omit<UsageEntry, "at">) {
    try {
        fs.mkdirSync(config.dataDir, { recursive: true });
        fs.appendFileSync(FILE(), JSON.stringify({ at: new Date().toISOString(), ...e }) + "\n");
    } catch { /* never break a reply over the log */ }
}

function entries(sinceMs: number): UsageEntry[] {
    let raw = "";
    try { raw = fs.readFileSync(FILE(), "utf8"); } catch { return []; }
    const out: UsageEntry[] = [];
    for (const line of raw.split("\n")) {
        if (!line) continue;
        try { const e = JSON.parse(line); if (new Date(e.at).getTime() >= sinceMs) out.push(e); } catch { /* skip */ }
    }
    return out;
}

function sum(list: UsageEntry[]) {
    const byKind: Record<string, number> = {}, byModel: Record<string, number> = {};
    let tokens = 0, apiUsd = 0;
    for (const e of list) {
        const t = (e.tokensIn || 0) + (e.tokensOut || 0);
        tokens += t; apiUsd += e.apiUsd || 0;
        byKind[e.kind] = (byKind[e.kind] || 0) + 1;
        const m = /opus/.test(e.model) ? "opus" : /sonnet/.test(e.model) ? "sonnet" : /haiku/.test(e.model) ? "haiku" : e.model;
        byModel[m] = (byModel[m] || 0) + 1;
    }
    return { requests: list.length, tokens, byKind, byModel, apiEquivalentUsd: Math.round(apiUsd * 100) / 100 };
}

// The last limit info the SDK pushed during a chat (rate_limit_event).
let lastLimit: { status: string; type?: string; utilization?: number; resetsAt?: string; seenAt: string } | null = null;
export function noteRateLimit(info: any) {
    if (!info) return;
    lastLimit = { status: info.status, type: info.rateLimitType, utilization: info.utilization, resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : undefined, seenAt: new Date().toISOString() };
}

/** Claude Code's /usage numbers for the plan. Null if they can't be read. */
async function planLimits(timeoutMs = 20000): Promise<any | null> {
    if (config.chatMode !== "pro") return null;
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    async function* idle() { await hold; } // a session that sends no message, so this costs nothing
    const abort = new AbortController();
    const cwd = path.join(config.dataDir, "chat"); fs.mkdirSync(cwd, { recursive: true });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "ANTHROPIC_API_KEY") env[k] = v;
    env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
    const q: any = query({ prompt: idle() as any, options: { cwd, tools: [], settingSources: [], strictMcpConfig: true, skills: [], settings: { disableClaudeAiConnectors: true }, persistSession: false, abortController: abort, env } as any });
    const drain = (async () => { try { for await (const _ of q) { /* nothing */ } } catch { /* closed */ } })();
    try {
        const call = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
        if (typeof call !== "function") return null;
        const r = await Promise.race([call.call(q, { skipBehaviors: true }), new Promise((_, no) => setTimeout(() => no(new Error("timed out")), timeoutMs))]);
        return r;
    } catch { return null; }
    finally { release(); abort.abort(); await Promise.race([drain, new Promise((r) => setTimeout(r, 2000))]); }
}

const pct = (w: any) => (w && typeof w.utilization === "number" ? Math.round(w.utilization) : null);
const when = (iso: string | null | undefined) => {
    if (!iso) return null;
    const d = new Date(iso);
    return d.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
};

/** Everything about usage, for the my_usage tool. */
export async function usageReport() {
    const now = Date.now();
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const plan = await planLimits();
    const rl = plan?.rate_limits;
    return {
        plan: rl ? {
            subscription: plan.subscription_type,
            five_hour_used_pct: pct(rl.five_hour), five_hour_resets: when(rl.five_hour?.resets_at),
            week_used_pct: pct(rl.seven_day), week_resets: when(rl.seven_day?.resets_at),
            week_opus_used_pct: pct(rl.seven_day_opus), week_sonnet_used_pct: pct(rl.seven_day_sonnet),
            note: "These are the plan's totals: claude.ai, Claude Code, Claude in Chrome and Jarvis together."
        } : { unavailable: true, last_limit_seen: lastLimit, note: "Couldn't read the plan's /usage numbers just now; he can see them at claude.ai → Settings → Usage." },
        jarvis_today: sum(entries(day.getTime())),
        jarvis_last_7_days: sum(entries(now - 7 * 86400000)),
        note: config.chatMode === "pro"
            ? "Jarvis runs on his Claude plan, so it costs $0 per message; apiEquivalentUsd is only what the same work would have cost on the API, to compare. Builds (Claude Code) usually use the most."
            : "Jarvis is in API mode (billed to his API key); per-request cost isn't tracked here, see console.anthropic.com."
    };
}

/** A spoken one-liner, for the quick answer (no Claude). */
export async function usageSentence(): Promise<string> {
    const r: any = await usageReport();
    const t = r.jarvis_today;
    const mine = `Today I've made ${t.requests} request${t.requests === 1 ? "" : "s"} to Claude${t.requests ? ` (${Object.entries(t.byModel).map(([m, n]) => `${n} ${m}`).join(", ")})` : ""}`;
    if (r.plan.unavailable) return `${mine}. I couldn't read your plan's percentage just now, sir; claude.ai, Settings, Usage has it.`;
    const p = r.plan;
    const parts = [];
    if (p.five_hour_used_pct !== null) parts.push(`${p.five_hour_used_pct}% of your 5-hour limit${p.five_hour_resets ? `, resetting ${p.five_hour_resets}` : ""}`);
    if (p.week_used_pct !== null) parts.push(`${p.week_used_pct}% of this week's${p.week_resets ? `, resetting ${p.week_resets}` : ""}`);
    return `Your Claude plan is at ${parts.join(", and ") || "an unknown level"}, counting everything, not just me. ${mine}.`;
}
