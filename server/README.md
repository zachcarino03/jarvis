# server/: local brain (Node + TypeScript)

Runs only on this Mac (127.0.0.1) and starts at login. Planned layout (PLAN.md §3):

- `agents/`: scout, advisor, operator (prompts + tool lists)
- `tools/`: github, gmail, calendar, memory, projects, web
- `coding/`: bridge to Claude Code (`claude -p`, Pro login) or the Agent SDK (API key)
- `approvals.ts`: approval queue + action log
