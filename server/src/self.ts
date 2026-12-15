// Jarvis suggesting how it could be better, and (only with Zach's approval) changing its own code.
// How it stays safe:
//  - Ideas come from plain notes about where Jarvis stumbled (tool errors, "I can't", failed Mac
//    actions, unverified times, slow or heavy turns), written without Claude.
//  - A proposal is a card. Nothing is touched until Zach approves it.
//  - Approval creates a separate copy of the repo (a git worktree) on its own branch, self/<name>.
//    The running Jarvis is never edited. The coding agent works only in that copy.
//  - Safety-critical files are off limits to that agent even after approval: the approval gates,
//    the localhost/passcode guard, config, scripts, memory, the project's rules and package files.
//  - Jarvis never merges, pushes or restarts itself. After the build it runs the type check and
//    tests, lists what changed, and tells Zach the commands to review and adopt it himself.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";

const run = promisify(execFile);
const git = (cwd: string, ...args: string[]) => run("git", args, { cwd, timeout: 60_000 }).then((r) => r.stdout.trim());

// ---------- friction notes ----------
export type NoteKind = "tool_error" | "cant_do" | "mac_failed" | "unverified_time" | "slow" | "heavy";
const NOTES = () => path.join(config.dataDir, "self-notes.jsonl");
export function noteFriction(kind: NoteKind, detail: string) {
    try { fs.appendFileSync(NOTES(), JSON.stringify({ at: new Date().toISOString(), kind, detail: String(detail).replace(/\s+/g, " ").slice(0, 200) }) + "\n", { mode: 0o600 }); } catch { /* never break a reply */ }
}
/** "I can't ..." style replies are a hint Jarvis lacked something. */
export const looksLikeCantDo = (reply: string) => /\bI (can't|cannot|couldn't|could not|am unable to|don't have a way to|don't know how to)\b/i.test(reply);

export function frictionSummary(days = 30) {
    let raw = ""; try { raw = fs.readFileSync(NOTES(), "utf8"); } catch { /* none yet */ }
    const counts: Record<string, number> = {}, examples = new Map<string, { kind: string; detail: string; n: number }>();
    for (const l of raw.split("\n")) {
        if (!l) continue;
        let e: any; try { e = JSON.parse(l); } catch { continue; }
        if (Date.now() - new Date(e.at).getTime() > days * 86400000) continue;
        counts[e.kind] = (counts[e.kind] || 0) + 1;
        const key = `${e.kind}:${String(e.detail).toLowerCase().slice(0, 60)}`;
        const x = examples.get(key) || { kind: e.kind, detail: e.detail, n: 0 }; x.n++; examples.set(key, x);
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return { days, total, counts, top_examples: [...examples.values()].sort((a, b) => b.n - a.n).slice(0, 8) };
}

// ---------- proposals ----------
export interface Proposal {
    slug: string; title: string; why: string; change: string; risk: "low" | "medium";
    status: "proposed" | "approved" | "built" | "adopted" | "discarded" | "reverted"; folder?: string; branch?: string; base?: string; createdAt: string; builtAt?: string;
    reviewedHead?: string; review?: { commits: string[]; diff_stat: string; typecheck: string; tests: string; test_file_lines: { added: number; removed: number } };
    preMergeSha?: string; mergeSha?: string;
}
const FILE = () => path.join(config.dataDir, "self-proposals.json");
const load = (): Proposal[] => { try { return JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch { return []; } };
const save = (p: Proposal[]) => fs.writeFileSync(FILE(), JSON.stringify(p.slice(-100), null, 2));
export const listProposals = () => load();
export const getProposal = (slug: string) => load().find((p) => p.slug === slug) || null;
const slugOf = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "change";

export function createProposal(i: { title: string; why: string; change: string; risk?: string }): Proposal {
    const title = String(i.title || "").trim().slice(0, 100), why = String(i.why || "").trim().slice(0, 600), change = String(i.change || "").trim().slice(0, 1500);
    if (title.length < 5 || why.length < 10 || change.length < 20) throw new Error("A proposal needs a title, the reason (with evidence) and a concrete change.");
    const all = load();
    let slug = slugOf(title);
    if (all.some((p) => p.slug === slug && p.status !== "discarded")) slug = `${slug}-${all.length + 1}`;
    const p: Proposal = { slug, title, why, change, risk: i.risk === "medium" ? "medium" : "low", status: "proposed", createdAt: new Date().toISOString() };
    save([...all, p]);
    return p;
}
const update = (slug: string, patch: Partial<Proposal>) => { const all = load(); const p = all.find((x) => x.slug === slug); if (!p) throw new Error("No such proposal."); Object.assign(p, patch); save(all); return p; };
export const discardProposal = (slug: string) => update(slug, { status: "discarded" });

// ---------- the protected list ----------
const PROTECTED: RegExp[] = [
    /^server\/src\/(builder|self|approvals|paths|config|index)\.ts$/, // approval gates, the build gate, this file, the localhost/passcode guard, settings
    /^scripts\//, /^config\//, /^memory\//, /^data\//, /^documents\//,
    /^\.env/, /^\.git(\/|$)/, /^\.claude\//, /^package(-lock)?\.json$/, /^(CLAUDE|AGENTS|PLAN)\.md$/,
    /(^|\/)node_modules(\/|$)/ // the installed packages are shared with the real Jarvis through a link; it must never be committed
];
export const protectedReason = (rel: string): string | null => {
    const r = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    return PROTECTED.some((re) => re.test(r)) ? `${r} is a protected file: Jarvis may not change its own safety rules, settings, scripts, memory or package files. Tell Zach what change you'd need there instead.` : null;
};
export const isSelfProject = (name: string) => /^zach-jarvis(-self-[a-z0-9-]+)?$/.test(name);

/** Called for every tool call in a build of Jarvis's own code. Returns why it's blocked, or null. */
export function selfBlock(tool: string, input: any, dir: string): string | null {
    if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)) {
        const p = String(input.file_path ?? input.notebook_path ?? "");
        if (!p) return null;
        const abs = path.resolve(path.isAbsolute(p) ? p : path.join(dir, p));
        return protectedReason(path.relative(dir, abs));
    }
    if (tool === "Bash") {
        const c = String(input.command || "");
        if (/\bgit\s+(merge|rebase|worktree|switch|checkout|reset|branch\s+-[dD]|push|remote|config)\b/.test(c)) return "Merging, switching branches and pushing are Zach's to do, not mine.";
        const writes = /(>>?|\btee\b|\bsed\s+-i|\bperl\s+-i|\bmv\b|\bcp\b|\brm\b|\btruncate\b|\bdd\b|\bchmod\b|\bgit\s+(apply|restore|rm)\b|\bpython3?\b|\bnode\s+-e|\bnpm\s+(install|i|ci|uninstall)\b)/;
        const mentions = c.match(/[\w./-]*(builder\.ts|self\.ts|approvals\.ts|paths\.ts|config\.ts|index\.ts|gate-hook|scripts\/|config\/|memory\/|\.env|\.git\b|package(-lock)?\.json|CLAUDE\.md|AGENTS\.md|PLAN\.md)/);
        if (mentions && writes.test(c)) return `That command would change ${mentions[0]}, which is protected.`;
    }
    return null;
}

// ---------- the separate copy ----------
const workspaceOf = (slug: string) => path.join(config.projectsDir, `zach-jarvis-self-${slug}`);

/** On approval: a git worktree on self/<slug>, so the running Jarvis is never edited. */
export async function approveProposal(slug: string): Promise<Proposal> {
    const p = getProposal(slug);
    if (!p || p.status !== "proposed") throw new Error("That proposal isn't waiting for approval.");
    const repo = config.selfRepo;
    const folder = workspaceOf(slug), branch = `self/${slug}`;
    if (fs.existsSync(folder)) throw new Error(`${path.basename(folder)} already exists.`);
    const base = await git(repo, "rev-parse", "HEAD");
    fs.mkdirSync(config.projectsDir, { recursive: true });
    await git(repo, "worktree", "add", "-b", branch, folder, base);
    // Share the installed packages so tests can run without an install.
    for (const nm of ["node_modules", path.join("app", "node_modules")]) {
        const src = path.join(repo, nm), dst = path.join(folder, nm);
        if (fs.existsSync(src) && !fs.existsSync(dst)) { try { fs.symlinkSync(src, dst, "dir"); } catch { /* optional */ } }
    }
    // A link is a file to git, and the .gitignore line "node_modules/" only matches folders, so a
    // "git add -A" committed it once. Keep it out of this copy's commits whatever the .gitignore says.
    try { const ex = path.join((await git(folder, "rev-parse", "--git-path", "info/exclude")).replace(/^(?!\/)/, folder + "/"), ""); fs.mkdirSync(path.dirname(ex), { recursive: true }); fs.appendFileSync(ex, "\nnode_modules\napp/node_modules\n"); } catch { /* the .gitignore covers it too */ }
    return update(slug, { status: "approved", folder: path.basename(folder), branch, base });
}
/** Undo: remove the copy and the branch (only while nothing has been adopted). */
export async function removeWorkspace(slug: string) {
    const p = getProposal(slug); if (!p?.folder) return;
    const repo = config.selfRepo;
    try { await git(repo, "worktree", "remove", "--force", path.join(config.projectsDir, p.folder)); } catch { /* already gone */ }
    try { await git(repo, "branch", "-D", p.branch!); } catch { /* already gone */ }
    update(slug, { status: "discarded" });
}

/** The task given to the coding agent: the approved change plus fixed rules. */
export function buildTask(p: Proposal): string {
    return `You are improving Jarvis's own code in this folder (a copy on branch ${p.branch}; the running Jarvis is not affected).
APPROVED CHANGE: ${p.title}
WHY: ${p.why}
WHAT TO DO: ${p.change}
RULES: keep the change small and focused. Do not edit protected files (server/src/builder.ts, self.ts, approvals.ts, paths.ts, config.ts, index.ts, scripts/, config/, memory/, package.json, lock files, .env). Do not install packages, merge, switch branches or push. Keep Claude usage low: do not add anything that calls Claude on a timer. Add or update a test for what you change. Run "npm run typecheck" and "npm test"; commit with a clear message only if both pass; if you cannot make them pass, stop and say what is wrong.`;
}

/** After a build: what changed, whether the checks pass, and whether any protected file was touched. */
export async function reviewWorkspace(slug: string) {
    const p = getProposal(slug); if (!p?.folder || !p.base) throw new Error("That proposal has no copy yet.");
    const dir = path.join(config.projectsDir, p.folder);
    const names = (await git(dir, "diff", "--name-only", `${p.base}..HEAD`)).split("\n").filter(Boolean);
    const stat = await git(dir, "diff", "--stat", `${p.base}..HEAD`);
    const log = (await git(dir, "log", "--oneline", `${p.base}..HEAD`)).split("\n").filter(Boolean);
    const touchedProtected = names.filter((n) => protectedReason(n));
    const tests = (await git(dir, "diff", "--numstat", `${p.base}..HEAD`, "--", "server/test").catch(() => "")).split("\n").filter(Boolean)
        .map((l) => l.split("\t")).reduce((a, [add, del]) => ({ added: a.added + (Number(add) || 0), removed: a.removed + (Number(del) || 0) }), { added: 0, removed: 0 });
    const check = async (script: string) => {
        try { await run("npm", ["run", script, "--silent"], { cwd: dir, timeout: 240_000, maxBuffer: 4_000_000 }); return "passed"; }
        catch (e: any) { return `FAILED: ${String(e.stdout || e.stderr || e.message).split("\n").filter(Boolean).slice(-6).join(" | ").slice(0, 400)}`; }
    };
    const typecheck = log.length ? await check("typecheck") : "not run (no commits)";
    const tests_run = log.length ? await check("test") : "not run (no commits)";
    const safe = !touchedProtected.length && typecheck === "passed" && tests_run === "passed" && log.length > 0;
    if (log.length) update(slug, { status: "built", builtAt: new Date().toISOString(), reviewedHead: safe ? await git(dir, "rev-parse", "HEAD") : undefined, review: safe ? { commits: log, diff_stat: stat, typecheck, tests: tests_run, test_file_lines: tests } : undefined });
    return {
        branch: p.branch, folder: p.folder, commits: log, files_changed: names, diff_stat: stat,
        typecheck, tests: tests_run, test_file_lines: tests,
        protected_files_touched: touchedProtected,
        ready_to_adopt: safe,
        how_to_adopt: safe ? [`cd ${config.selfRepo}`, `git diff ${p.base.slice(0, 7)}...${p.branch}`, `git merge ${p.branch}`, "bash scripts/restart.sh"] : [],
        note: safe ? "Nothing is merged, pushed or restarted yet. An ADOPT card is on his screen; the push and restart cards follow once he adopts. Say if test lines were removed." : "NOT ready: say plainly what failed or what was blocked; don't call it done."
    };
}


// ---------- adopting, pushing, restarting (each is its own approval card) ----------
export type SelfOp = "adopt" | "push" | "restart";
const branchOf = (repo: string) => git(repo, "symbolic-ref", "--short", "HEAD");

/** Merge the approved, checked branch into the live repo. Refuses if anything changed since the review. */
export async function adoptProposal(slug: string): Promise<{ proposal: Proposal; preMergeSha: string; mergeSha: string; branch: string }> {
    const p = getProposal(slug);
    if (!p || p.status !== "built" || !p.reviewedHead || !p.branch || !p.folder) throw new Error("That change hasn't passed its checks, so it can't be adopted.");
    const repo = config.selfRepo, dir = path.join(config.projectsDir, p.folder);
    if ((await git(repo, "rev-parse", p.branch)) !== p.reviewedHead) throw new Error("The branch changed after it was checked. Nothing was merged; ask Jarvis to check it again.");
    const touched = (await git(repo, "diff", "--name-only", `${p.base}..${p.branch}`)).split("\n").filter(Boolean).filter((n) => protectedReason(n));
    if (touched.length) throw new Error(`It touches protected files (${touched.join(", ")}). Nothing was merged.`);
    // Jarvis edits its own memory files all the time, so a few modified files are normal. Only refuse
    // when an uncommitted change is in a file this branch also changes (git itself would refuse that merge).
    const names = (await git(repo, "diff", "--name-only", `${p.base}..${p.branch}`)).split("\n").filter(Boolean);
    const dirty = (await git(repo, "diff", "--name-only", "HEAD")).split("\n").filter(Boolean);
    const clash = dirty.filter((f) => names.includes(f));
    if (clash.length) throw new Error(`You have uncommitted changes in ${clash.join(", ")}, which this change also edits. Commit or stash those first, then adopt again. Nothing was merged.`);
    const branch = await branchOf(repo).catch(() => { throw new Error("Your Jarvis folder isn't on a branch (detached HEAD). Nothing was merged."); });
    const pre = await git(repo, "rev-parse", "HEAD");
    try { await git(repo, "merge", "--no-ff", "--no-edit", "-m", `Adopt self-improvement: ${p.title}`, p.branch); }
    catch (e: any) { await git(repo, "merge", "--abort").catch(() => {}); throw new Error(`The merge had conflicts (your Jarvis changed since the copy was made), so nothing was merged: ${String(e.stderr || e.message).split("\n")[0].slice(0, 160)}`); }
    const merged = await git(repo, "rev-parse", "HEAD");
    try { await git(repo, "worktree", "remove", "--force", dir); } catch { /* fine */ }
    const updated = update(slug, { status: "adopted", preMergeSha: pre, mergeSha: merged });
    return { proposal: updated, preMergeSha: pre, mergeSha: merged, branch };
}
/** Undo an adoption: only while it's the latest commit and hasn't been pushed. */
export async function undoAdopt(slug: string) {
    const p = getProposal(slug);
    if (!p?.mergeSha || !p.preMergeSha || p.status !== "adopted") throw new Error("Nothing to undo.");
    const repo = config.selfRepo;
    if ((await git(repo, "rev-parse", "HEAD")) !== p.mergeSha) throw new Error(`Other commits came after it. Undo it by hand: git revert -m 1 ${p.mergeSha.slice(0, 7)}`);
    if (await git(repo, "branch", "-r", "--contains", p.mergeSha).catch(() => "")) throw new Error(`It's already pushed. Undo it with: git revert -m 1 ${p.mergeSha.slice(0, 7)}`);
    // --keep moves back to before the merge but leaves your other uncommitted edits (like Jarvis's memory notes) alone.
    try { await git(repo, "reset", "--keep", p.preMergeSha); }
    catch (e: any) { throw new Error(`Can't undo while you have uncommitted changes in files the merge touched: ${String(e.stderr || e.message).split("\n")[0].slice(0, 160)}`); }
    try { await git(repo, "branch", "-D", p.branch!); } catch { /* fine */ }
    update(slug, { status: "reverted" });
}

/** What a push would send: the branch, the remote, and the commits not on the remote yet. */
export async function pushPlan() {
    const repo = config.selfRepo;
    const branch = await branchOf(repo);
    if (!/^[\w./-]+$/.test(branch)) throw new Error("Odd branch name; push it by hand.");
    const remote = (await git(repo, "remote", "get-url", "origin").catch(() => "")) || "";
    if (!remote) throw new Error("This folder has no GitHub remote called origin.");
    await git(repo, "fetch", "origin", branch).catch(() => {}); // so "ahead" is accurate; failure is fine
    const range = (await git(repo, "rev-parse", "--verify", "-q", `origin/${branch}`).catch(() => "")) ? `origin/${branch}..HEAD` : "HEAD";
    const commits = (await git(repo, "log", "--oneline", "-n", "15", range)).split("\n").filter(Boolean);
    return { branch, remote: remote.replace(/\/\/[^@/]*@/, "//"), commits };
}
export async function pushNow() {
    const plan = await pushPlan();
    if (!plan.commits.length) return { pushed: false, note: "Nothing new to push.", ...plan };
    try { await run("git", ["push", "origin", plan.branch], { cwd: config.selfRepo, timeout: 90_000 }); }
    catch (e: any) { throw new Error(`The push didn't go through: ${String(e.stderr || e.message).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 240)}. You can run \`git push origin ${plan.branch}\` in Terminal.`); }
    return { pushed: true, ...plan };
}

/** Restart Jarvis (rebuilds the HUD, then the Mac's launch agent restarts the server). Checks the code first. */
export async function restartNow() {
    const repo = config.selfRepo;
    try { await run("npm", ["run", "typecheck", "--silent"], { cwd: repo, timeout: 240_000, maxBuffer: 4_000_000 }); }
    catch (e: any) { throw new Error(`The code doesn't pass the type check right now, so I won't restart into it: ${String(e.stdout || e.message).split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300)}. Undo the adoption from the action log.`); }
    if (!fs.existsSync(path.join(repo, "scripts", "restart.sh"))) throw new Error("scripts/restart.sh isn't here.");
    const log = fs.openSync(path.join(config.dataDir, "restart.log"), "a");
    const child = spawn("bash", ["scripts/restart.sh"], { cwd: repo, detached: true, stdio: ["ignore", log, log] });
    child.unref();
    return { restarting: true };
}
