// "Learn my projects": read every local project + GitHub repo, have Claude write
// a short factual note for each, and queue each note as an approval card.
import { createMessage, type JarvisEvent } from "./agent.ts";
import { proposeMemoryWrite } from "./approvals.ts";
import { readMemory } from "./memory.ts";
import { scanAllProjects, type ProjectFacts } from "./projects.ts";
import { listRepos } from "./github.ts";

export const slug = (s: string) => s.toLowerCase().replace(/\.git$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const NOTE_PROMPT = `Write a short memory note (Markdown, at most ~25 lines) about one of Zach's software projects, for his personal assistant to remember.
Use ONLY the facts given. If something isn't evident, write "unknown" rather than guessing. Format:
# <Project name>
- What it is: (one or two sentences)
- Stack: …
- Where it lives: local folder / GitHub repo (private or public) / live URL if known
- Last activity: date + last commit message
- Status / next steps: what looks unfinished (from README TODOs, empty sections, etc.), or "unknown"
If an existing note is given, keep every line Zach wrote by hand that is still true, update the rest, and don't drop information. Output only the note.`;

async function writeNote(facts: unknown, existing: string | null): Promise<string> {
    const res: any = await createMessage({
        max_tokens: 2000,
        system: NOTE_PROMPT,
        messages: [{ role: "user", content: `FACTS:\n${JSON.stringify(facts, null, 1).slice(0, 14000)}\n\nEXISTING NOTE:\n${existing ?? "(none)"}` }],
        output_config: { effort: "low" }
    });
    return res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim() + "\n";
}

export async function learnProjects(emit: (e: JarvisEvent) => void) {
    emit({ type: "step", id: "local", text: "Reading your projects folder", state: "run" });
    const local = await scanAllProjects();
    emit({ type: "step", id: "local", text: `Found ${local.length} local project${local.length === 1 ? "" : "s"}`, state: "done" });

    emit({ type: "step", id: "gh", text: "Checking GitHub", state: "run" });
    let repos: any[] = [];
    let seesPrivate = false;
    try {
        const r = await listRepos();
        repos = r.repos; seesPrivate = r.seesPrivate;
        emit({ type: "step", id: "gh", text: `${repos.length} repos on GitHub${seesPrivate ? "" : " (public only — add GITHUB_TOKEN to see private ones)"}`, state: "done" });
    } catch (err: any) {
        emit({ type: "step", id: "gh", text: `GitHub unavailable: ${err.message}`, state: "fail" });
    }

    // Pair local folders with their GitHub repo by remote URL.
    type Item = { key: string; local?: ProjectFacts; repo?: any };
    const items = new Map<string, Item>();
    for (const p of local) {
        const m = p.remote?.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/i);
        const key = slug(m ? m[2] : p.name);
        items.set(key, { key, local: p, repo: repos.find((r) => slug(r.name) === key) });
    }
    for (const r of repos) if (!items.has(slug(r.name))) items.set(slug(r.name), { key: slug(r.name), repo: r });

    let queued = 0;
    const list = [...items.values()].slice(0, 40);
    const worker = async () => {
        while (list.length) {
            const it = list.shift()!;
            const file = `projects/${it.key}.md`;
            const sid = `n-${it.key}`;
            emit({ type: "step", id: sid, text: `Writing a note: ${it.key}`, state: "run" });
            try {
                const facts = { localFolder: it.local ?? "not on this Mac", github: it.repo ?? "not found on GitHub" };
                const note = await writeNote(facts, readMemory(file));
                const ap = proposeMemoryWrite(file, note, `Project note: ${it.key}`, "scan");
                if (ap) { queued++; emit({ type: "approval", id: ap.id, summary: ap.summary }); }
                emit({ type: "step", id: sid, text: ap ? `Note ready for approval: ${it.key}` : `No changes: ${it.key}`, state: ap ? "wait" : "done" });
            } catch (err: any) {
                emit({ type: "step", id: sid, text: `${it.key}: ${err.message}`, state: "fail" });
            }
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { local: local.length, repos: repos.length, queued };
}
