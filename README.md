# J.A.R.V.I.S. — a personal AI operator

**A personal assistant that runs on my Mac. It plans app ideas with me, writes code in my projects, watches my email, calendar and GitHub, and asks before it changes anything.**

![Jarvis HUD](docs/screenshots/jarvis-hud.jpg)

> Runs locally on macOS (`127.0.0.1` only), so there's no hosted demo. The screenshot shows the HUD with no data connected. A full user guide is in [docs/GUIDE.md](docs/GUIDE.md).

---

## What it does

Jarvis is three agents sharing one memory:

| Agent | Can see | Can do | Needs approval for |
|---|---|---|---|
| **Scout** | Gmail, Calendar, Drive, GitHub, memory | Gathers facts and reports them with sources; builds the morning brief | Nothing. It's read-only. |
| **Advisor** | Everything the Scout sees, plus the web | Acts as a cofounder: idea interviews, tech-stack choices, priorities, essay feedback | Nothing. It only advises. |
| **Operator** | One project folder at a time | Writes and runs code through the Claude Agent SDK, drafts emails and calendar events, builds spreadsheets and slide decks | Installing, deleting, pushing, deploying, sending, and any memory change |

Other highlights:
- **Voice:** "Hey Jarvis", double-clap wake, dictation, and a local text-to-speech model (Kokoro) that starts talking after the first sentence.
- **Proactive:** a morning brief, a Sunday weekly review, and a check every 90 minutes of calendar, deadlines, email, GitHub builds and live sites. It only speaks up when something changed.
- **Files:** turns a photo of a timetable into recurring calendar events, and makes `.xlsx` files (with working formulas), `.pptx` decks and documents.
- **Phone access:** through Tailscale, with a passcode and lockout.

## Tech stack

| Layer | Tech |
|---|---|
| HUD | React, Vite, TypeScript, Tailwind CSS v4 (canvas-rendered orb) |
| Server | Node.js + TypeScript (`tsx`), Express 5 |
| AI | Claude API (tool use, streaming) and the Claude Agent SDK for coding |
| Integrations | Gmail / Calendar / Drive (OAuth), GitHub REST, Playwright, macOS automation |
| Voice | Kokoro TTS running locally (`kokoro-js`) |
| Files | ExcelJS, PptxGenJS, unpdf, marked |
| Tests | Node's built-in test runner, 65 server tests using a fake Claude API |

## Architecture

```mermaid
flowchart TB
    subgraph Mac["My Mac (127.0.0.1 only)"]
      HUD[HUD<br/>React + Vite] <-->|REST + streaming| S[Express server]
      S --> R{Model router}
      R -->|small talk| H[Haiku]
      R -->|most things| SO[Sonnet]
      R -->|plans, code, files| O[Opus]
      S --> T[Tool layer<br/>memory · projects · github · google<br/>browser · office · mac actions]
      T --> AQ[Approval queue<br/>+ undoable action log]
      S --> B[Builder<br/>Claude Agent SDK<br/>one project folder]
      B -->|risky command| AQ
      S --> P[Proactive timer<br/>brief · weekly · 90-min check]
      S --> M[(memory/*.md<br/>plain Markdown)]
      S --> TTS[Kokoro TTS]
    end
    T --> G[Gmail · Calendar · Drive]
    T --> GH[GitHub API]
    Phone[iPhone] -->|Tailscale + passcode| S
```

**How one request flows**

1. You type or say something. The **router** picks a model by intent: Haiku for small talk, Sonnet for most things, Opus for planning, code and files ("think hard" forces Opus). Some questions, like "when is my next class?", are answered straight from `schedule.md` with no model call at all.
2. The model calls **tools**. Read tools (Gmail search, GitHub, memory) run right away.
3. Anything that **changes** something (writing memory, sending email, creating an event, a Google Doc) becomes an **approval card** in the HUD showing exactly what will happen, with a diff for memory edits.
4. Approved actions go into the **action log**, and where possible they can be **undone**. Memory edits restore the old text.
5. For builds, the **Operator** runs the Claude Agent SDK inside a single project folder. Ordinary commands (tests, builds, `git commit`) run on their own. Installs, deletes, pushes, deploys and downloads pause for an **ALLOW / DENY** card, and no answer means denied.

**Server layout**

```
server/src/
├── index.ts        routes, localhost + Origin guard, phone passcode
├── agent.ts        tool definitions, the tool loop, model routing
├── approvals.ts    approval queue + undoable action log
├── builder.ts      the Operator: Claude Agent SDK, ALLOW/DENY cards
├── self.ts         self-improvement in a git worktree (see below)
├── proactive.ts    brief, weekly review, 90-minute checks
├── google.ts       Gmail / Calendar / Drive
├── memory.ts       Markdown memory with approval-gated writes
├── office.ts, slides.ts, documents.ts   xlsx / pptx / docs
└── quick.ts, timetable.ts, mailwatch.ts answers that don't need Claude
```

## Hardest problems I solved

### 1. Letting an AI act on my behalf without it doing something I'd regret
The rule is **propose, then approve**. Every action that writes, sends, deletes, pushes or spends becomes a card that shows exactly what will happen. Applied actions are logged with enough state to undo them. The coding agent is boxed into one folder, `.env` files are always off-limits, and any command not on a safe list blocks until I press ALLOW. **A timeout counts as DENY.** The server only listens on localhost and checks the `Origin` header, so a random website can't POST to it.

### 2. Jarvis improving its own code safely
Jarvis keeps notes on where it struggled (tool errors, "I can't…" replies, slow turns) without using Claude. From those it can suggest an improvement to itself. If I approve, it:
- creates a **separate git worktree** on a `self/<name>` branch, so the running Jarvis is never touched;
- blocks the coding agent from **safety-critical files** (approval gates, the localhost guard, config, memory, package files) even after approval;
- runs the type check and tests, then lists what changed.

**It never merges, pushes or restarts itself.** I review the change and adopt it.

### 3. Cost and latency
Model routing by intent, instant answers that skip Claude entirely, and background checks that do nothing when nothing changed keep it cheap. Text-to-speech starts on the first finished sentence instead of the whole reply, so it feels responsive. Chat sessions also stopped loading every connector, which cut usage noticeably.

### 4. Tool schemas the API would accept
As the tool list grew past 40 tools, the API started rejecting the definitions ("too many strict tools", "too many parameters with union types"). I restructured the schemas and split tool sets by model tier (Haiku doesn't get the web tools) so every request stays valid.

## Run it

Requires macOS, Node 20.11+, and an Anthropic API key (or a logged-in Claude Code).

```bash
npm install
cp .env.example .env               # add ANTHROPIC_API_KEY, GITHUB_TOKEN
cp -r memory.example memory        # then fill in memory/me.md
npm run dev                        # HUD on :5173, server on :4545
```

Tests and type checks:

```bash
npm test
npm run typecheck
```

See [docs/GUIDE.md](docs/GUIDE.md) for autostart, Google sign-in, phone access, voice and every feature switch.

---

Built by [Zach Cariño](https://github.com/zachcarino03).
