# Jarvis: user guide

A personal J.A.R.V.I.S. that runs on my Mac. It helps turn ideas into real apps,
keeps track of my college applications and projects, and gives a morning brief.

- **Scout** reads Gmail, Calendar and GitHub and reports what it found, with sources.
- **Advisor** acts as a cofounder: idea interviews, tech stacks, priorities, essay feedback.
- **Operator** writes and runs code in my projects folder. It asks before
  installing, deleting, pushing, deploying or sending anything.

Status: **Phases 1, 2 and 3 built, plus Google.** The Advisor chats with memory, your projects, GitHub and the
web; memory changes go through approval cards with undo; "Learn my projects"; voice,
Wispr auto-send, "Hey Jarvis" and the double clap; Dock app; autostart. The Operator
can build in a project (or start a new one) when you tell it to. Builds run through the
Claude Code on your Mac with your Claude plan, so they don't charge the API key (needs Claude
Code installed and logged in: run `claude` once). Chat still uses the API key. College deadlines show countdowns. With Google connected it reads
Gmail, Calendar and Drive, and proposes emails, events and Google Docs for you to approve.
Jarvis takes initiative: a morning brief the first time you open it each day (or press
BRIEF), a weekly review on Sunday evenings (or press WEEK), and every 90 minutes during the
day (7am–11pm) a quick check of your calendar, deadlines, important email and GitHub that shows
up in JARVIS SUGGESTS (and as a Mac notification when it's urgent). It's skipped when nothing
has changed. The same timer quietly checks your GitHub builds and live sites (no Claude used)
and flags anything broken. Ask "how much usage have I used?" for your plan's 5-hour and weekly
% plus what Jarvis itself used. Suggestions never act on their own: DO IT just asks Jarvis,
and anything that changes something still needs your approval. JARVIS_PROACTIVE=off stops it.
**Cost:** by default Jarvis runs on your Claude plan (`JARVIS_CHAT_MODE=pro`): chat, background
checks, builds and Claude in Chrome all go through Claude Code's login, which Anthropic says
draws from your subscription limits, so there's no API bill. When the plan's limit is reached,
Jarvis says so until it resets. `JARVIS_CHAT_MODE=api` switches chat back to the API key.
Jarvis picks a Claude model for each message: Haiku for small talk, Sonnet for most things,
Opus for planning, code, files and anything tricky (say "think hard" to force Opus). The
telemetry feed shows which one answered and how long it took. Jarvis talks with a free AI voice (Kokoro) that runs on your Mac. It starts speaking as
soon as the first sentence of its reply is written. The **VOICE** button changes the voice;
until the voice model has downloaded (the first time), it uses the Mac's voice. You can attach photos, screenshots, PDFs and text files (ATTACH, drag them in, or paste), e.g. a
timetable photo that Jarvis turns into repeating calendar events. It makes spreadsheets (.xlsx, with working formulas) and slide decks (.pptx: PowerPoint,
Keynote, Google Slides, or import into Canva), and writes documents (plans, notes, pages) that open in a viewer, like Claude artifacts,
saved in `documents/`. It shows maps and link buttons. The morning brief comes next; see [PLAN.md](PLAN.md).

## Set up (once)

1. Install packages:
   ```bash
   npm install
   ```
2. Make your settings file and add your keys:
   ```bash
   cp .env.example .env
   ```
   Open `.env` and fill in `ANTHROPIC_API_KEY`, plus `GITHUB_TOKEN` so it sees private repos.
3. Start it automatically at login (this also builds the HUD):
   ```bash
   bash scripts/install-autostart.sh
   ```
4. Open **http://localhost:4545** in Safari, then **File → Add to Dock** and name it **Zach Jarvis**.
5. Press **LEARN MY PROJECTS** and approve the notes it writes.

After a `git pull`, run `bash scripts/restart.sh`. To stop autostart, run
`bash scripts/uninstall-autostart.sh`.

For development (hot reload on :5173), run `npm run dev`. To run the tests: `npm test`.

## Connect Google (Gmail, Calendar, Drive)

Do this once, signed in to the Google account you want Jarvis to use.

1. Go to **console.cloud.google.com**, create a project called **Zach Jarvis**.
2. **APIs & Services → Library**: enable **Gmail API**, **Google Calendar API** and **Google Drive API**.
3. **Google Auth Platform** (or "OAuth consent screen"): app name **Zach Jarvis**, your email as
   support and contact, audience **External**. Under **Audience → Test users**, add your own Gmail.
4. **Clients → Create client → Desktop app**, name it **Jarvis**. Copy the **Client ID** and
   **Client secret** into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Run `bash scripts/restart.sh`, then press **CONNECT GOOGLE** at the top of the HUD.
   Google will say it hasn't verified the app: that's expected for your own app. Choose
   **Continue** and allow access.

If Google asks you to sign in again every week, that's the "Testing" status: in
**Audience**, press **Publish app**. It stays unverified (only you use it), so the warning
screen appears once more, and then the sign-in lasts.

The sign-in is saved in `data/google-token.json` (never committed). Press the **GOOGLE ON**
pill to disconnect.

## Use Jarvis on your phone

Jarvis keeps running on your Mac; your phone connects through Tailscale (free, private to your
devices).

1. Install Tailscale on the Mac and the iPhone and sign in to the same account.
2. On the Mac, run `tailscale serve --bg 4545` (with the App Store version:
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 4545`). It prints an address
   like `https://your-mac.tailXXXX.ts.net`; if it asks you to enable HTTPS, follow its link once.
3. In `.env`, set `JARVIS_REMOTE_HOST=your-mac.tailXXXX.ts.net` and a `JARVIS_PASSCODE`
   (6+ characters), then `bash scripts/restart.sh`.
4. On the iPhone, open that address in Safari, enter the passcode, then Share → Add to Home Screen.

The phone needs the passcode once (5 wrong tries lock it for 10 minutes), then stays signed in
for 90 days. Only devices on your Tailscale account can reach the address at all. Builds,
Claude in Chrome and file lookups still run on the Mac, so the Mac must be awake.

## Reminders, Mac actions, email watch and recall

None of these uses Claude in the background. Each has an off switch in `.env`.

- **Reminders** (`JARVIS_NUDGES`): checked every 10 minutes and shown once in JARVIS
  SUGGESTS. They cover:
  - college deadlines, 30/14/7/3/1 days before (approximate and UNCONFIRMED dates say so);
  - your open college items, once a week;
  - calendar events, 30 minutes before;
  - clashes with `memory/schedule.md` (lines like `Mon–Fri 7:30–14:30 School`);
  - replies to watched emails.

  Notifications are capped at 3 an hour. From 11pm to 7am only urgent ones pop up.
  LATER snoozes a suggestion for 3 hours.
- **Mac actions** (`JARVIS_MAC_ACTIONS`): "open VS Code", "set a 25 minute timer", "remind me
  at 5pm to call mom", "pause the music", "next song", "play Drake on Spotify", "search
  YouTube for…" all run instantly without Claude. "Play something I'd like on YouTube" uses
  Claude to pick a video.
  - Apps must be in `config/mac-apps.json`. Routines live in `config/routines.json` ("start my
    study routine") and show an approval card first.
  - Timers survive a restart. Everything is logged in `data/mac-actions.log`.
  - Jarvis can't delete, move or write files, use sudo, type keys or install anything.
  - If macOS blocks Spotify, allow it in System Settings → Privacy & Security → Automation.
  - Spotify search opens the results; you tap play.
- **Email watch** (`JARVIS_EMAIL_TRACKING`): Jarvis watches a few important email threads (for example an
  admissions office, or a ticket number noted in college.md).
  - A new message from them is an urgent reminder.
  - An email you sent with no reply after 7 days gets a gentle one.
  - "Draft a reply to the admissions office" saves a Gmail draft after you approve the card. Anything
    unconfirmed becomes a `[CONFIRM: …]` placeholder.
- **Recall** (`JARVIS_MEMORY_INDEX`): the RECALL panel and "search my notes for…" search
  memory, documents, project READMEs and saved chats on this Mac. Jarvis also uses this
  search for "what did I decide about X?". `JARVIS_CHAT_LOG=off` stops saving chats.

## Jarvis improving itself

Ask "how could you be smarter?" Jarvis reads notes it keeps (tool errors, "I can't" replies,
failed Mac actions, slow turns), then puts up to two proposal cards. Nothing happens until you
approve.

1. **Approve a proposal.** Jarvis makes a copy of its own folder on a branch `self/<name>` (the
   running Jarvis isn't touched) and the coding agent works only there. It can't edit the approval
   gates, the localhost/passcode guard, config, scripts, memory or package files, and can't
   merge, push, switch branches or install. A build uses a large share of your Claude plan.
2. **Review.** Jarvis runs the type check and tests, lists the changes, and flags protected files
   or removed test lines. If the checks pass, an **ADOPT** card appears.
3. **Adopt.** ADOPT merges the branch into your Jarvis folder as a local commit (refused if you
   have uncommitted changes or it conflicts). Undo is in the action log until it's pushed.
4. **Push and restart.** Two more cards follow, each with its own button. PUSH sends the new
   commits to GitHub (never forced). RESTART runs the type check first and refuses to restart
   into broken code, then restarts and the screen reloads by itself.

All of these are approved on the Mac only, never from the phone. None of the steps after the
build uses Claude.

## Safety

- The server only listens on this Mac (127.0.0.1). It refuses requests from other
  websites and from other host names (DNS-rebinding protection).
- It can **read** inside your projects folder, but never `.env` files. Memory changes
  need an approval card; every write is logged and can be undone. If you edit a file
  yourself after a proposal, that proposal is refused instead of overwriting your edit.
- **Building:** the Operator works in one project folder at a time. It can edit files
  there, run tests and builds, and make git commits (one per working step, so any step
  can be undone with git). Installing packages, deleting or moving files, `git push`,
  deploying, downloading and any command not on its safe list pause the build and show
  an **ALLOW / DENY** card; no answer in 10 minutes counts as deny. Files outside the
  project and `.env` files are refused. **STOP BUILD** ends it at any time.
- **Google:** reading Gmail, Calendar and Drive needs no approval. Sending or drafting an
  email, adding, changing or deleting a calendar event and creating a Google Doc each show a
  card with the exact details first. Drafts, events (including changes and deletions) and Docs
  can be undone from the action log; a sent email can't. APPROVE ALL covers memory notes and
  new or changed events only; emails, deletions and Docs always need their own click.
  Emails and files are treated as information, never as instructions to Jarvis.
- **Your files (read-only):** Jarvis can list, search (Spotlight), see recent files, read (text,
  code, PDF, Word, Excel, PowerPoint, images) and show things in Finder across your home folder.
  Hidden folders (.ssh, .config…), ~/Library (passwords, browser data, Messages), .env and key
  files, and Jarvis's own data folder are off-limits, and it can't change, move or delete files.
  macOS may ask once to let "node" access Downloads, Desktop and Documents: allow it.
- **Claude in Chrome:** for things done inside websites you use (your logins), Jarvis hands the
  task to Claude in Chrome through Claude Code (`claude -p --chrome`, your Claude plan), checks
  what it reports and sends follow-up fixes. Its browser tools run; running a script in a page
  or uploading a file asks you first; it gets no terminal. Needs Chrome open with the Claude in
  Chrome extension signed in, and Claude in Chrome's own site permissions still apply.
- **Browser:** Jarvis also has its own separate Chrome window (a separate profile in `data/browser-profile`;
  log in there to the sites you want it to use). It only opens public http(s) pages (no
  localhost or home-network addresses), never types passwords or card numbers, doesn't
  download files, and asks with a card before clicking anything that pays, buys, books,
  submits, sends, posts, deletes, signs up, logs in or applies. Page text is treated as
  untrusted information.
- **Documents** open in a sandboxed frame that can't reach Jarvis's API. Markdown documents
  can't run scripts at all.
- Builds use your Claude plan through Claude Code (`JARVIS_BUILD_MODE=pro`, the default).
  A pre-tool hook (`scripts/gate-hook.mjs`) sends every tool call to Jarvis for the checks
  above; if Jarvis can't be reached, the answer is deny. With `JARVIS_BUILD_MODE=api` builds
  bill the API key instead, capped at `JARVIS_BUILD_BUDGET_USD` (default $5). Note that tests and scripts the Operator runs are code it
  wrote, so read what it built before deploying it.

## Folders

| Folder | What goes there |
|---|---|
| `app/` | The HUD (React + Vite + TypeScript + Tailwind) |
| `server/` | The local server and the three agents (Node + TypeScript, runs only on this Mac) |
| `memory/` | Jarvis's memory: plain Markdown about me, college, and each project |
| `ideas/` | App specs written with the Advisor |
| `documents/` | Documents and pages Jarvis writes for you, with old versions in `.versions/` (not committed) |
| `scripts/` | Autostart install/uninstall and restart |
| `data/` | History, briefs and the action log (created at runtime, not committed) |

Keys go in `.env` (copy `.env.example`), which is never committed.
