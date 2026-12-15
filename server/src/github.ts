// GitHub, read-only. With GITHUB_TOKEN it sees private repos too; without it,
// only public repos of GITHUB_USER.
import { config } from "./config.ts";

async function gh(pathname: string) {
    const res = await fetch(`https://api.github.com${pathname}`, {
        headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "zach-jarvis",
            ...(config.githubToken ? { Authorization: `Bearer ${config.githubToken}` } : {})
        }
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
}

export async function listRepos() {
    const repos: any[] = config.githubToken
        ? await gh("/user/repos?per_page=100&sort=pushed&affiliation=owner")
        : await gh(`/users/${config.githubUser}/repos?per_page=100&sort=pushed`);
    return {
        seesPrivate: !!config.githubToken,
        repos: repos.map((r) => ({
            name: r.name, full_name: r.full_name, private: r.private, description: r.description,
            language: r.language, homepage: r.homepage || null, pushed_at: r.pushed_at,
            default_branch: r.default_branch, open_issues: r.open_issues_count, url: r.html_url
        }))
    };
}

export async function repoActivity(name: string) {
    const full = name.includes("/") ? name : `${config.githubUser}/${name}`;
    if (!/^[\w.-]+\/[\w.-]+$/.test(full)) throw new Error("Bad repo name.");
    const [repo, commits, runs] = await Promise.all([
        gh(`/repos/${full}`),
        gh(`/repos/${full}/commits?per_page=5`).catch(() => []),
        gh(`/repos/${full}/actions/runs?per_page=3`).catch(() => ({ workflow_runs: [] }))
    ]);
    return {
        name: repo.full_name, description: repo.description, homepage: repo.homepage, private: repo.private,
        language: repo.language, pushed_at: repo.pushed_at, open_issues: repo.open_issues_count,
        recent_commits: (commits as any[]).map((c) => ({ date: c.commit?.author?.date, message: String(c.commit?.message || "").split("\n")[0], sha: String(c.sha).slice(0, 7) })),
        recent_builds: ((runs as any).workflow_runs || []).map((r: any) => ({ name: r.name, status: r.status, conclusion: r.conclusion, at: r.created_at }))
    };
}
