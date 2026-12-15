// Every file Jarvis reads or writes goes through here, so it can never step
// outside the folders it's allowed in (no "../", no symlink escapes).
import fs from "node:fs";
import path from "node:path";

export class PathError extends Error {}

export function insideRoot(root: string, rel: string): string {
    if (typeof rel !== "string" || rel.includes("\0")) throw new PathError("Bad path.");
    const rootReal = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
    const target = path.resolve(rootReal, rel.replace(/^[/\\]+/, ""));
    const check = (p: string) => {
        const r = path.relative(rootReal, p);
        if (r.startsWith("..") || path.isAbsolute(r)) throw new PathError(`"${rel}" is outside the allowed folder.`);
    };
    check(target);
    // Follow symlinks for anything that exists (or its nearest existing parent).
    let probe = target;
    while (!fs.existsSync(probe) && probe !== rootReal) probe = path.dirname(probe);
    if (fs.existsSync(probe)) check(fs.realpathSync(probe));
    return target;
}

export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".vercel", ".turbo", "coverage", ".cache", "out", ".expo", "Pods", "venv", ".venv", "__pycache__"]);

export function looksBinary(buf: Buffer) {
    const n = Math.min(buf.length, 4000);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
}
