// Project health: a quiet check of Zach's GitHub builds and live sites. It uses no Claude at
// all: it reads GitHub and loads each site's homepage. When something breaks it adds one
// suggestion (no voice, no pop-up); when it's fixed again the suggestion clears itself.
import { listRepos, repoActivity } from "./github.ts";
import { putSystemSuggestion, resolveSuggestion } from "./proactive.ts";

export interface HealthIssue { key: string; title: string; detail: string; action: string }

async function siteDown(url: string): Promise<string | null> {
    try {
        const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(12000) });
        return r.status >= 400 ? `it answers with error ${r.status}` : null;
    } catch (e: any) { return `it doesn't load (${String(e?.cause?.code || e?.name || "no answer")})`; }
}

/** Check builds and sites of repos touched in the last 30 days. Returns what's broken now. */
export async function checkHealth(): Promise<HealthIssue[]> {
    const { repos } = await listRepos();
    const recent = repos.filter((r: any) => Date.now() - new Date(r.pushed_at).getTime() < 30 * 86400000).slice(0, 8);
    const issues: HealthIssue[] = [], healthy: string[] = [];
    for (const r of recent) {
        const a = await repoActivity(r.name).catch(() => null);
        const b = a?.recent_builds?.[0];
        if (b && b.status === "completed" && b.conclusion === "failure") {
            issues.push({ key: `health-build-${r.name}`, title: `${r.name}: the latest build failed`, detail: `“${b.name}” failed on GitHub (${String(b.at).slice(0, 16).replace("T", " ")}).`, action: `Look into why the latest ${r.name} build failed on GitHub and tell me how to fix it` });
        } else if (b?.conclusion === "success") healthy.push(`health-build-${r.name}`);
        if (r.homepage && /^https?:\/\//.test(r.homepage)) {
            const why = await siteDown(r.homepage);
            if (why) issues.push({ key: `health-site-${r.name}`, title: `${r.name}'s site looks down`, detail: `${r.homepage}: ${why}.`, action: `Check why ${r.homepage} (${r.name}) is down` });
            else healthy.push(`health-site-${r.name}`);
        }
    }
    for (const i of issues) putSystemSuggestion({ key: i.key, title: i.title, detail: i.detail, action: i.action, urgency: "today" });
    for (const k of healthy) resolveSuggestion(k);
    return issues;
}
