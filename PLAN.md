# Zach's Jarvis — plan

A personal J.A.R.V.I.S. on Zach's Mac: helps turn ideas into real apps, knows
his college applications and projects, and has the same Scout / Operator /
Advisor setup as the Athlete Factory Jarvis. Lives in its own repo and folder
(`zach-jarvis`), opens in VS Code, runs from a Dock app. Nothing here is built
yet; this is the plan to agree on first.

---

## 1. What it does

**"Okay Jarvis, I have an idea…"**
1. **Advisor** interviews you like a cofounder: who it's for, web or phone,
   logins, payments, the smallest first version.
2. Recommends a stack you already know where it fits (React + Vite + TS +
   Tailwind, Next.js, Express + Postgres, Firebase, Vercel, the Claude API) and
   says when something new is worth learning.
3. Writes a one-page spec (`ideas/<name>.md`): features, screens, data, steps.
   You approve it.
4. **Operator** builds it step by step in `~/Documents/VScode Projects/<name>`, showing every
   step live, and asks before anything risky.
5. Remembers the project, so "let's continue the booking app" picks up where
   you left off.

**College:** knows every school, deadline, essay and decision; reminds you
what's due; spots admissions emails (with Gmail connected) and offers to update
the tracker.

**Daily:** a morning brief (deadlines, classes, GitHub activity, what's broken)
and three priorities, with any recommendation you ignored resurfacing.

## 2. The three agents

| Agent | Can see | Can do | Needs your approval |
|---|---|---|---|
| **Scout** | Gmail (read), Google Calendar, GitHub (repos, builds, issues), your memory files | Gather and report, every fact with its source. Builds the brief. | Never writes anything. |
| **Advisor** | Everything the Scout sees, your memory, the web | Talk, plan ideas, choose stacks, explain code, give essay feedback, set daily priorities | Nothing to approve; it only advises. |
| **Operator** | Your project folders | Write and run code (through Claude Code), git commits, draft emails and calendar events, update the college tracker | Installing packages, deleting files, git push, deploying, anything outside `~/Documents/VScode Projects`, sending or creating anything in Gmail or Calendar, changing the college tracker. |

Same safety model as the gym Jarvis: approval cards ("I will push 3 commits
to vibewright/main"), Live Operations, a log of everything done. For code, undo
and history are git commits.

## 3. How it's built

```
zach-jarvis/                 ← open this folder in VS Code
├── app/                     HUD (React + Vite + TS + Tailwind, ported from the gym Jarvis design)
├── server/                  Node + TypeScript, runs only on this Mac (127.0.0.1)
│   ├── agents/              scout.ts, advisor.ts, operator.ts (prompts + tools)
│   ├── tools/               github, gmail, calendar, memory, projects, web
│   ├── coding/              bridge to Claude Code (see §5)
│   └── approvals.ts         approval queue + action log
├── memory/                  plain Markdown, the personal memory
│   ├── me.md                about you, goals, preferences
│   ├── college.md           schools, deadlines, status (seeded from your pinned chat)
│   └── projects/<name>.md   one per project
├── ideas/                   specs written with the Advisor
├── data/                    briefs, action log, conversation history (JSON)
├── scripts/install-autostart.sh   starts the server when you log in (macOS LaunchAgent)
├── .env                     keys (gitignored)
└── PLAN.md
```

- **No hosting needed** for the core: the server runs on your Mac and starts
  at login, and the Dock app (Safari "Add to Dock") points at it.
- **No database:** memory and history are files. The whole folder (except
  `.env` and `data/` if you prefer) can be a private GitHub repo for backup.
- Reused from the gym Jarvis: HUD, voice, Wispr auto-send, "Hey Jarvis" and
  clap wake, Dock app, approval cards, Live Operations, version history.

## 4. Phases (each one usable on its own)

1. ✅ **Foundation (built):** repo, folder, HUD port, local server, Dock app, autostart.
   Advisor chat with `memory/`. *Done when:* you can open Jarvis from the Dock
   and talk to it, and it knows who you are.
2. ✅ **College (built):** import `college.md`; tracker panel on the HUD; deadline
   reminders; update it by voice (with approval). *Done when:* "what's due this
   week?" is answered correctly.
3. ✅ **Builder (built, option B: Agent SDK + API key):** the Operator codes in `~/Documents/VScode Projects` through Claude Code, with
   approvals for installs, deletes, pushes and deploys; the idea → spec →
   build flow. *Done when:* an idea becomes a running local app you approved
   step by step.
4. **Scout + brief** (Gmail, Calendar and Drive access built; morning brief still to do): GitHub, Gmail and Calendar; morning brief with three
   priorities. *Done when:* the brief is right two mornings in a row.
5. **Later (optional):** brief and alerts while the laptop is off (small cloud
   job), phone access.

## 5. Accounts, keys and cost

- **Claude Pro (you have it):** includes Claude Code.
  - **Coding, option A (uses Pro):** the Operator sends coding tasks to the
    Claude Code already installed and logged in on your Mac (`claude -p` in the
    project folder), so it counts against your Pro limits. Anthropic's docs
    restrict claude.ai login in *products offered to others*; they don't
    explicitly cover running it for your own use, so we treat this as
    "your own Claude Code, automated by you".
  - **Coding, option B (fully documented):** the Claude Agent SDK with an
    **API key**, billed per use.
  - **Chosen: option A** (`JARVIS_BUILD_MODE=pro`, the default), with B (`api`) as a switch.
    The approval cards work in both: in A, a Claude Code pre-tool hook asks Jarvis first.
- **Chat, Scout, brief and voice:** the API (an Anthropic key, like the gym
  Jarvis) at a few cents per exchange on a fast model, or routed through
  option A.
- **Pro limits** reset every few hours. Heavy coding days may hit them, and
  Max raises them. Decide after a week of real use.
- **Connections:**
  - GitHub token (read; push only after approval)
  - Google sign-in for Gmail (read and drafts) and Calendar
  - Optional: Wispr Flow for dictation

## 6. Ground rules

- It only touches files inside `~/Documents/VScode Projects` and `zach-jarvis/`.
- It asks before installing, deleting, pushing, deploying, sending or spending.
- It never makes up facts about your applications: if it isn't in
  `college.md` or an email, it says it doesn't know.
- It stays separate from the Athlete Factory Jarvis: different repo, keys and
  data.
- Check each class's AI policy; Jarvis is a tutor and builder, not a
  ghostwriter for graded work.

## 7. Before Phase 1

1. ~~Create a private GitHub repo `zach-jarvis` and a folder~~
   (done: `~/Documents/VScode Projects/zach-jarvis`).
2. Ask your pinned Claude chat for a full college summary and save it as
   `memory/college.md`.
3. Choose coding option A (Pro) or B (API key), or start with A.
4. Have your Anthropic API key ready for the chat side (or decide to route
   chat through option A).
