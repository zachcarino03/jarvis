# Instructions for Claude working in this repo

This is Zach's personal Jarvis. Read PLAN.md before changing anything.

- It is separate from the Athlete Factory Jarvis (zachcarino03/Athlete-Factory-management-app).
  Don't copy that app's data or keys here. Copying the HUD design and patterns is fine.
- Stack: React + Vite + TypeScript + Tailwind (app/) and Node + TypeScript (server/).
- The server listens on 127.0.0.1 only.
- Safety rules from PLAN.md §6 are requirements. The Operator never pushes,
  deploys, installs, deletes, sends or spends without an approval card.
- memory/ files are personal. Keep them factual, and never invent application details.

Commands: `npm test` (server tests; they use temp folders and a fake Claude API, never the
real memory/), `npm run typecheck`, `npm run build`, `npm run dev`.
Server: server/src/ (index.ts routes + localhost guard, agent.ts tools/loop, approvals.ts,
projects.ts, github.ts, scan.ts, builder.ts = the Operator's coding agent + ALLOW/DENY cards). HUD: app/src/ (App.tsx, components/Orb.tsx, lib/).
