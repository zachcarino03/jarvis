// Read-only look at Zach's projects folder: what each project is, its stack,
// git remote and last commit. Also file reading and searching inside a project.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.ts";
import { insideRoot, looksBinary, SKIP_DIRS } from "./paths.ts";

const run = promisify(execFile);

export interface ProjectFacts {
    name: string;
    folder: string;
    remote: string | null;
    lastCommit: { date: string; message: string } | null;
    packageName: string | null;
    description: string | null;
    dependencies: string[];
    stack: string[];
    deploy: string[];
    topLevel: string[];
    readme: string | null;
    fileCount: number;
}

const CACHE = path.join(config.dataDir, "projects.json");

export function listProjectFolders(): string[] {
    if (!fs.existsSync(config.projectsDir)) return [];
    return fs.readdirSync(config.projectsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
}

export function projectRoot(name: string) {
    if (!listProjectFolders().includes(name)) throw new Error(`No project folder called "${name}". Projects: ${listProjectFolders().join(", ")}`);
    return insideRoot(config.projectsDir, name);
}

function readJson(p: string): any {
    try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

function guessStack(deps: string[], top: string[]): string[] {
    const has = (d: string) => deps.includes(d);
    const s: string[] = [];
    if (has("next")) s.push("Next.js");
    if (has("vite")) s.push("Vite");
    if (has("react")) s.push("React");
    if (has("vue")) s.push("Vue");
    if (has("typescript") || top.includes("tsconfig.json")) s.push("TypeScript");
    if (has("tailwindcss") || has("@tailwindcss/vite") || has("@tailwindcss/postcss")) s.push("Tailwind");
    if (has("express")) s.push("Express");
    if (has("firebase") || top.includes("firebase.json")) s.push("Firebase");
    if (has("pg") || has("@prisma/client") || has("drizzle-orm")) s.push("Postgres");
    if (has("@supabase/supabase-js")) s.push("Supabase");
    if (has("@clerk/clerk-react") || has("@clerk/express") || has("@clerk/nextjs")) s.push("Clerk");
    if (has("@anthropic-ai/sdk")) s.push("Claude API");
    if (has("openai")) s.push("OpenAI API");
    if (has("expo") || has("react-native")) s.push("React Native");
    if (!s.length && top.some((f) => f.endsWith(".html"))) s.push("HTML/CSS/JS");
    return s;
}

function countFiles(dir: string, cap = 5000): number {
    let n = 0;
    const walk = (d: string) => {
        if (n >= cap) return;
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (n >= cap) return;
            if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(path.join(d, e.name)); }
            else n++;
        }
    };
    walk(dir);
    return n;
}

export async function projectFacts(name: string): Promise<ProjectFacts> {
    const root = projectRoot(name);
    const top = fs.readdirSync(root).filter((f) => !f.startsWith(".") || [".vercel", ".firebaserc"].includes(f));
    // package.json at the root, or in common sub-folders (monorepos like verova)
    const pkgs = ["", "frontend", "backend", "app", "server", "web", "client"]
        .map((sub) => readJson(path.join(root, sub, "package.json")))
        .filter(Boolean);
    const deps = [...new Set(pkgs.flatMap((p: any) => Object.keys({ ...(p.dependencies || {}), ...(p.devDependencies || {}) })))];
    let remote: string | null = null;
    let lastCommit: ProjectFacts["lastCommit"] = null;
    if (fs.existsSync(path.join(root, ".git"))) {
        try { remote = (await run("git", ["-C", root, "remote", "get-url", "origin"], { timeout: 5000 })).stdout.trim() || null; } catch { /* no remote */ }
        try {
            const out = (await run("git", ["-C", root, "log", "-1", "--format=%cI%x1f%s"], { timeout: 5000 })).stdout.trim();
            if (out) { const [date, message] = out.split("\x1f"); lastCommit = { date, message }; }
        } catch { /* no commits */ }
    }
    const readmeName = top.find((f) => /^readme\.md$/i.test(f));
    const readme = readmeName ? fs.readFileSync(path.join(root, readmeName), "utf8").slice(0, 3000) : null;
    const deploy = [
        top.includes("vercel.json") || top.includes(".vercel") ? "Vercel" : "",
        top.includes("firebase.json") || top.includes(".firebaserc") ? "Firebase" : "",
        top.includes("netlify.toml") ? "Netlify" : "",
        top.includes("Dockerfile") ? "Docker" : ""
    ].filter(Boolean);
    return {
        name,
        folder: root,
        remote,
        lastCommit,
        packageName: pkgs[0]?.name || null,
        description: pkgs[0]?.description || null,
        dependencies: deps.slice(0, 40),
        stack: guessStack(deps, top),
        deploy,
        topLevel: top.slice(0, 40),
        readme,
        fileCount: countFiles(root)
    };
}

export async function scanAllProjects(): Promise<ProjectFacts[]> {
    const all: ProjectFacts[] = [];
    for (const name of listProjectFolders()) {
        try { all.push(await projectFacts(name)); } catch { /* skip unreadable */ }
    }
    fs.writeFileSync(CACHE, JSON.stringify({ scannedAt: new Date().toISOString(), projects: all.map(({ readme, ...rest }) => rest) }, null, 2));
    return all;
}

export function cachedProjects(): { scannedAt: string | null; projects: Omit<ProjectFacts, "readme">[] } {
    try { return JSON.parse(fs.readFileSync(CACHE, "utf8")); } catch { return { scannedAt: null, projects: [] }; }
}

export function readProjectFile(name: string, rel: string, start?: number | null, end?: number | null) {
    const root = projectRoot(name);
    const p = insideRoot(root, rel);
    if (rel.split(/[/\\]/).some((part) => part === ".env" || part.startsWith(".env."))) throw new Error("Jarvis doesn't read .env files (they hold keys).");
    if (!fs.existsSync(p)) throw new Error(`${rel} doesn't exist in ${name}.`);
    if (fs.statSync(p).isDirectory()) {
        return { project: name, path: rel, directory: fs.readdirSync(p).filter((f) => !SKIP_DIRS.has(f)).slice(0, 200) };
    }
    const buf = fs.readFileSync(p);
    if (looksBinary(buf)) throw new Error(`${rel} is a binary file.`);
    const lines = buf.toString("utf8").split("\n");
    const a = Math.max(1, start || 1);
    const b = Math.min(lines.length, end || a + 199, a + 299);
    return { project: name, path: rel, total_lines: lines.length, from: a, to: b, code: lines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join("\n") };
}

export function searchProject(name: string, query: string, limit = 40) {
    const root = projectRoot(name);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) throw new Error("Give some text to search for.");
    const hits: { path: string; line: number; text: string }[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
        if (hits.length >= limit || scanned > 4000) return;
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (hits.length >= limit) return;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(full); continue; }
            if (e.name.startsWith(".env")) continue;
            let buf: Buffer;
            try { if (fs.statSync(full).size > 400_000) continue; buf = fs.readFileSync(full); } catch { continue; }
            scanned++;
            if (looksBinary(buf)) continue;
            buf.toString("utf8").split("\n").forEach((line, i) => {
                if (hits.length < limit && words.every((w) => line.toLowerCase().includes(w))) {
                    hits.push({ path: path.relative(root, full), line: i + 1, text: line.trim().slice(0, 200) });
                }
            });
        }
    };
    walk(root);
    return { project: name, query, matches: hits };
}
