// The conversation loop: Claude + Jarvis's tools. Emits step events so the HUD
// can show "Live Operations" as it works.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.ts";
import { listMemory, readMemory, memoryContext, collegeSummary } from "./memory.ts";
import { proposeMemoryWrite, proposeGoogle, listApprovals, rememberFact } from "./approvals.ts";
import * as google from "./google.ts";
import { documentPage, readDocument as readDoc } from "./documents.ts";
import { cachedProjects, listProjectFolders, projectFacts, readProjectFile, searchProject } from "./projects.ts";
import { listRepos, repoActivity } from "./github.ts";
import { systemPrompt } from "./prompts.ts";
import { historyBlock, recordMessage, recordTool, setConversation } from "./history.ts";
import { looksLikeCantDo, noteFriction } from "./self.ts";
import { runBuild, runChromeTask } from "./builder.ts";
import { listDocuments, readDocument, saveDocument } from "./documents.ts";
import { checkPresentation, checkSpreadsheet } from "./office.ts";
import * as browser from "./browser.ts";
import * as files from "./files.ts";

export type JarvisEvent =
    | { type: "step"; id: string; text: string; state: "run" | "done" | "fail" | "wait" }
    | { type: "sources"; items: { title: string; url: string }[] }
    | { type: "approval"; id: string; summary: string }
    | { type: "gate"; id: string; title: string }
    | { type: "map"; title: string; embed: string; open: string }
    | { type: "link"; url: string; label: string }
    | { type: "document"; id: string; title: string }
    | { type: "reply"; text: string }
    | { type: "delta"; text: string }      // reply text as it's written, so speech can start early
    | { type: "delta_end" }
    | { type: "remembered"; fact: string }
    | { type: "stats"; model: string; tier: Tier; reason: string; firstWordMs: number | null; totalMs: number; toolCalls: number; tokensIn: number; tokensCached: number }
    | { type: "error"; message: string };

type Emit = (e: JarvisEvent) => void;

// The API allows at most 20 strict tools per request. Strict (guaranteed-valid input) is kept for
// the tools that change things or show things on screen; read-only lookups don't need it.
// The API also allows at most 16 "this or null" parameters across strict tools; the map and
// calendar-change tools aren't strict (their input is checked in code, and changes need approval).
const STRICT = new Set(["create_spreadsheet", "propose_memory_edit", "build_in_project", "propose_email", "propose_calendar_event", "save_document_to_drive", "create_document", "update_document", "open_link"]);
const tool = (name: string, description: string, properties: Record<string, unknown>) => ({
    name, description, ...(STRICT.has(name) ? { strict: true } : {}),
    input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
});

export const TOOLS: any[] = [
    tool("list_memory", "List the files in your memory folder.", {}),
    tool("read_memory", "Read one memory file (e.g. college.md, projects/verova.md).", { file: { type: "string" } }),
    tool("remember", "Save one lasting fact about Zach to me.md right away (no approval needed): a preference, goal, habit, person, routine or decision HE told you or confirmed. One short factual line, e.g. 'Prefers Tailwind over plain CSS' or 'Plays basketball on Tuesdays'. Not for college applications, projects or ideas (propose_memory_edit for those), not for one-off things, and never for secrets.", { fact: { type: "string" } }),
    tool("propose_memory_edit", "Propose new full contents for a memory file (create or update). Zach approves it on screen before anything is written. Use for lasting facts, status changes, project notes and idea specs.", {
        file: { type: "string", description: "Path inside memory/, ending in .md, e.g. projects/booking-app.md or ideas/booking-app.md" },
        content: { type: "string", description: "The complete new file content" },
        summary: { type: "string", description: "One line saying what changes, for the approval card" }
    }),
    tool("daily_brief", "Everything for his brief in one call, already worked out: today's timetable and calendar, free slots, clashes, deadlines with days left, open items, unread important email, watched email conversations, builds, what's waiting for approval, and candidate next steps. Each section says what was checked or that it couldn't be.", {}),
    tool("weekly_review", "Everything for his weekly review in one call: what got done in the last 7 days (Jarvis actions, documents, GitHub commits, past calendar), what may have slipped (passed college dates, open items, unread mail, ignored suggestions), and the next 7 days.", {}),
    tool("my_usage", "How much of Zach's Claude plan is used (5-hour and weekly %, reset times, for everything on his plan) and how much Jarvis itself used today and this week (requests, models, tokens). Use for any question about usage, limits or what Jarvis costs.", {}),
    {
        name: "search_memory",
        description: "Search Zach's notes, college/project memory, saved documents, project READMEs and past chats (local keyword search). Use to recall what he said, decided or wrote before. Returns up to 5 short snippets with source and date.",
        input_schema: { type: "object", additionalProperties: false, required: ["query"], properties: { query: { type: "string", description: "A few keywords" }, limit: { type: "integer" } } }
    },
    tool("read_self_notes", "Where Jarvis itself has stumbled lately (tool errors, \"I can't\" replies, failed Mac actions, unverified times, slow or heavy turns), plus its earlier self-improvement proposals and their status. Read this before proposing how to improve.", {}),
    {
        name: "suggest_self_improvement",
        description: "Propose ONE concrete improvement to Jarvis's own code. It shows Zach a card; nothing is touched until he approves. Use after read_self_notes or when he asks how you could be smarter. Give evidence from the notes or his messages, and a specific change (files or behaviour). At most two proposals at a time.",
        input_schema: { type: "object", additionalProperties: false, required: ["title", "why", "change"], properties: {
            title: { type: "string", description: "Short name, e.g. 'Answer \"what's due this week\" without Claude'" },
            why: { type: "string", description: "The evidence: what went wrong or was asked repeatedly, and what it costs" },
            change: { type: "string", description: "The specific change to make, in plain words" },
            risk: { type: "string", enum: ["low", "medium"] }
        } }
    },
    tool("propose_self_push_restart", "Put the \"push to GitHub\" and/or \"restart Jarvis\" cards on Zach's screen (each waits for his own OK). Use when he asks you to push or restart after a self-improvement was adopted.", { push: { type: "boolean" }, restart: { type: "boolean" } }),
    tool("build_self_improvement", "After Zach approved a proposal: build it in its separate copy of Jarvis's code, run the checks, and report. Only works for approved proposals. Never merges, pushes or restarts; he adopts it himself. Uses a large share of his Claude plan.", { slug: { type: "string" } }),
    tool("college_deadlines", "Zach's college timeline from college.md with real dates and days left (approx = only a month/season is known), plus open items. Use for 'what's due', 'how long until', reminders.", {}),
    tool("list_projects", "List the project folders on Zach's Mac with stack, git remote and last commit (from the last scan).", {}),
    tool("project_overview", "Fresh facts about one local project: stack, dependencies, deploy setup, last commit, top-level files, README.", { project: { type: "string" } }),
    tool("read_project_file", "Read a file (or list a folder) inside one of Zach's projects. Read-only; .env files are blocked.", {
        project: { type: "string" },
        path: { type: "string", description: "Path inside the project, e.g. src/App.tsx or . for the top folder" },
        start_line: { type: ["integer", "null"] },
        end_line: { type: ["integer", "null"] }
    }),
    tool("search_project", "Search the code of one project for text (lines containing all the words).", { project: { type: "string" }, query: { type: "string" } }),
    tool("github_repos", "List Zach's GitHub repositories (most recently pushed first).", {}),
    tool("github_repo", "Recent commits, builds and issue count for one GitHub repo.", { repo: { type: "string", description: "Repo name, e.g. verova" } }),
    tool("build_in_project", "OPERATOR: write code in one of Zach's projects (or a new one) using a coding agent. It edits files, runs tests and makes a git commit per working step. Installs, deletes, pushes and deploys pause for Zach's OK on screen. Takes minutes and uses Zach's Claude plan, so only use it after Zach has said to build, with a clear, specific task.", {
        project: { type: "string", description: "Existing project folder name, or the name for a new project" },
        task: { type: "string", description: "What to build or change, with the details agreed with Zach (spec, stack, acceptance checks)" },
        new_project: { type: "boolean", description: "true to create a new folder in his projects folder" },
        continue_last: { type: "boolean", description: "true to continue the last coding session in this project (follow-ups like 'now add dark mode'); false for an unrelated new task" }
    }),
    tool("create_document", "Write a document for Zach and open it on his screen, like an artifact: plans, specs, study notes, comparisons, checklists, research write-ups, letters he asked for. markdown for documents; html for a self-contained page when layout or interactivity matters (inline CSS/JS; CDN scripts allowed). Never write college essays or statements for him to submit.", {
        title: { type: "string" },
        format: { type: "string", enum: ["markdown", "html"] },
        content: { type: "string", description: "The full document" }
    }),
    tool("update_document", "Replace an existing document with a new full version (the old one is kept as a version) and reopen it on screen.", {
        document_id: { type: "string" },
        title: { type: "string" },
        format: { type: "string", enum: ["markdown", "html"] },
        content: { type: "string", description: "The full new document" }
    }),
    tool("create_spreadsheet", "Make a spreadsheet (.xlsx: opens in Excel, Numbers or Google Sheets) and show it on Zach's screen: budgets, trackers, comparisons, schedules, data tables. Numbers as numbers; formulas as strings starting with '=' (e.g. '=SUM(B2:B9)', Excel syntax, A1 references counting the header as row 1). Pass document_id to replace an earlier one, else null.", {
        document_id: { type: ["string", "null"] },
        title: { type: "string" },
        sheets: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "columns", "rows"], properties: {
            name: { type: "string" }, columns: { type: "array", items: { type: "string" } },
            rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "null"] } } }
        } } }
    }),
    {
        name: "create_presentation",
        description: `Make a designed slide deck (.pptx: opens in PowerPoint, Keynote, Google Slides, imports into Canva) and show it on Zach's screen. Design like a top startup pitch deck: one idea per slide, a short punchy headline, a small eyebrow label above it ("THE PROBLEM"), few words, real numbers. Vary the layouts. Layouts:
- title: cover. title, subtitle (tagline, shown in the accent colour), body (one-line description), items = people (title=name, body=role), optional stat.
- statement: dark slide with one huge headline; optional items as speech-bubble rows (label + body), e.g. "Teacher:" / "Today we start chapter five."
- stat: one huge number (stat.value, stat.caption, stat.source) in a dark card + 2-4 cards (items title + body).
- split: body = a bold statement on the left, subtitle = accent tagline; right panel shows bullets or a stat.
- cards: 2-6 cards (items: title, body; value = a big number like "$399"; label = a short tag or ✓ / ✗; rows = label/value lines like a price breakdown where the last row is the total). numbered=true adds 1-2-3 badges; highlight = index of the card to make dark.
- steps: a process left to right (items title + body), optional body = a callout band below.
- panels: left light panel (subtitle = its heading, bullets) and right dark panel (body = its heading, items = chips with title only).
- bars: dark; stat.value = big number, subtitle = tagline, body = one line; title = heading over the bars; items = bars (title, value text like "40% · $40,000", percent 0-100).
- closing: dark, centred; title, subtitle, bullets[0] = one bold line, cta = pill button text, body = small credits line.
- also section, bullets, two_column (bullets + bullets_right), quote.
Every slide can have speaker (footer right, e.g. "Zach · CEO") and notes (speaker notes). Deck: brand (footer left), accent (hex colour, e.g. "00A6A6"), theme light/dark, font (Poppins, Montserrat, Inter, Helvetica Neue, Avenir Next, Arial). Pass document_id to replace an earlier deck, else null.`,
        input_schema: {
            type: "object", additionalProperties: false, required: ["title", "slides"],
            properties: {
                document_id: { type: ["string", "null"] }, title: { type: "string" }, subtitle: { type: ["string", "null"] },
                brand: { type: "string" }, accent: { type: "string" }, font: { type: "string" }, theme: { type: "string", enum: ["light", "dark"] },
                slides: { type: "array", items: { type: "object", required: ["layout", "title"], properties: {
                    layout: { type: "string", enum: ["title", "statement", "stat", "split", "cards", "steps", "panels", "bars", "closing", "section", "bullets", "two_column", "quote"] },
                    eyebrow: { type: "string" }, title: { type: "string" }, subtitle: { type: "string" }, body: { type: "string" },
                    bullets: { type: "array", items: { type: "string" } }, bullets_right: { type: "array", items: { type: "string" } },
                    items: { type: "array", items: { type: "object", properties: {
                        title: { type: "string" }, body: { type: "string" }, value: { type: "string" }, label: { type: "string" }, percent: { type: "number" },
                        rows: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } } } }
                    } } },
                    stat: { type: "object", properties: { value: { type: "string" }, caption: { type: "string" }, source: { type: "string" } } },
                    numbered: { type: "boolean" }, highlight: { type: "integer" }, cta: { type: "string" }, speaker: { type: "string" }, notes: { type: "string" }
                } } }
            }
        }
    },
    tool("read_pending_edits", "Everything waiting for Zach's approval, with the exact proposed text: memory edits (file, summary, full proposed content) and other pending cards (email drafts, calendar changes, Mac routines). Call this before talking about \"the update\" or \"the draft\" that is waiting.", {}),
    tool("list_documents", "List the documents you've written for Zach.", {}),
    tool("read_document", "Read one of your documents.", { document_id: { type: "string" } }),
    // Google (Zach's own account). Reading is free; sending/creating goes through an approval card.
    tool("gmail_search", "Search Zach's Gmail. Uses Gmail search syntax, e.g. 'from:admissions@school.edu', 'subject:admission newer_than:30d', 'is:unread in:inbox'.", {
        query: { type: "string" }, max_results: { type: "integer", description: "1-25" }
    }),
    {
        name: "email_watch",
        description: "The email conversations Jarvis watches for replies (a visa application, a university's admissions office, ...): list where each stands (who wrote last, when), or add/remove one by a Gmail search. New replies and unanswered emails become reminders automatically.",
        input_schema: { type: "object", additionalProperties: false, required: ["action"], properties: {
            action: { type: "string", enum: ["list", "add", "remove"] }, label: { type: "string", description: "add/remove: who, e.g. ATU admissions" },
            gmail_search: { type: "string", description: "add: e.g. from:atu.ie" }
        } }
    },
    tool("check_inbox", "\"Anything new in my email?\": the whole inbox for the last few days (read and unread, every tab) plus where the watched conversations stand (see email_watch). Use this instead of gmail_search for any \"anything new / any replies\" question, and say what it covered.", { days: { type: "integer" } }),
    tool("gmail_read", "Read one email in full (from gmail_search).", { message_id: { type: "string" } }),
    tool("propose_email", "Propose an email from Zach's Gmail: send=false saves a draft, send=true sends it. Nothing happens until Zach approves the card on screen, which shows the exact text. Use thread_id to reply in a thread.", {
        to: { type: "string" }, cc: { type: ["string", "null"] }, subject: { type: "string" }, body: { type: "string", description: "Plain text, signed as Zach" },
        send: { type: "boolean" }, thread_id: { type: ["string", "null"] }
    }),
    tool("calendar_events", "Zach's Google Calendar events from days_back days ago to days_ahead days from now, optionally matching a search.", {
        days_ahead: { type: "integer" }, days_back: { type: "integer" }, query: { type: ["string", "null"] }
    }),
    tool("propose_calendar_event", "Propose adding an event to Zach's Google Calendar; he approves it on screen first. Times are his local time: 2026-11-20T15:00, or 2026-11-20 with all_day. For something weekly (a class), give the FIRST occurrence and a recurrence rule.", {
        title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, all_day: { type: "boolean" },
        location: { type: ["string", "null"] }, description: { type: ["string", "null"] },
        recurrence: { type: ["string", "null"], description: "Repeat rule, e.g. FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270601, or null for a one-off" }
    }),
    tool("propose_calendar_change", "Propose changing or deleting an existing event in Zach's Google Calendar (event_id from calendar_events; for a repeating series use its recurringEventId to change the whole series). He approves first; it can be undone. For update give the full new details; for delete the other fields can be null.", {
        event_id: { type: "string" }, change: { type: "string", enum: ["update", "delete"] },
        title: { type: "string", description: "The event's title (new title for update)" },
        start: { type: ["string", "null"] }, end: { type: ["string", "null"] }, all_day: { type: ["boolean", "null"] },
        location: { type: ["string", "null"] }, description: { type: ["string", "null"] }, recurrence: { type: ["string", "null"] }
    }),
    tool("drive_search", "Search Zach's Google Drive by name and content. An empty query lists his most recent files.", { query: { type: "string" } }),
    tool("drive_read", "Read a Google Doc, Sheet (as CSV), Slides or text file from Drive.", { file_id: { type: "string" } }),
    tool("save_document_to_drive", "Propose saving one of your documents to Zach's Google Drive as a Google Doc (he approves first).", { document_id: { type: "string" } }),
    // Zach's files (read-only): Downloads, Desktop, Documents and the rest of his home folder.
    tool("files_list", "List a folder on Zach's Mac (read-only), newest first. Paths like ~/Downloads, ~/Desktop, ~/Documents/School; empty for the home folder.", { path: { type: "string" } }),
    tool("files_search", "Find files on Zach's Mac with Spotlight, by name (in_content=false) or by words inside them (in_content=true).", { query: { type: "string" }, in_content: { type: "boolean" } }),
    tool("files_recent", "Files on Zach's Mac changed or downloaded in the last N days (default 3), newest first.", { days: { type: "integer" } }),
    tool("files_read", "Read a file on Zach's Mac: text and code, PDF, Word, Pages-style rich text, Excel, PowerPoint (text), or look at an image. Long files come 400 lines at a time (start_line/end_line).", {
        path: { type: "string" }, start_line: { type: ["integer", "null"] }, end_line: { type: ["integer", "null"] }
    }),
    tool("files_reveal", "Show a file or folder in Finder for Zach (selects it; doesn't open or run it).", { path: { type: "string" } }),
    tool("use_claude_in_chrome", "Hand a task to Claude in Chrome, which works in Zach's OWN Chrome (his logins: Canva, Google Docs/Slides, school portals, any site he's signed in to) and uses his Claude plan. Use it for anything to be done or made inside a website, e.g. 'make a pitch deck in Canva', 'add these dates to my school portal'. Write the task like a great prompt: the goal, all the content and details it needs, the style, and what 'done' looks like. When it reports back, check the summary against what Zach asked; if something is missing or wrong, call again with continue_last=true and a precise fix. It takes a few minutes.", {
        task: { type: "string" }, continue_last: { type: "boolean", description: "true to continue the previous browser task (fixes, follow-ups)" }
    }),
    // The browser: Jarvis's own Chrome window. Commits (pay, submit, send...) wait for Zach's OK.
    tool("browser_open", "Open a web page in Jarvis's Chrome window (Zach can watch it) and read it. Use for things that need clicking around: portals, school sites, Google Classroom, forms, comparing options across pages. For a quick fact, web_search is faster.", {
        url: { type: "string" }, new_tab: { type: "boolean" }
    }),
    tool("browser_read", "Read the current page again: its text and the clickable/typeable elements with refs like [e12].", {}),
    tool("browser_click", "Click an element by its ref. Buttons that pay, buy, book, submit, send, post, delete, sign up, log in or apply wait for Zach's OK.", { ref: { type: "string" } }),
    tool("browser_type", "Type into a field by its ref (or choose an option in a dropdown, or tick a checkbox). submit=true presses Enter afterwards (forms other than search wait for Zach's OK). Never for passwords or card details: Zach types those.", {
        ref: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" }
    }),
    tool("browser_scroll", "Scroll the page.", { direction: { type: "string", enum: ["down", "up"] } }),
    tool("browser_back", "Go back to the previous page.", {}),
    tool("browser_screenshot", "Look at the page as an image (for layouts, charts, images, or when the text isn't enough).", {}),
    tool("browser_tabs", "List the open tabs.", {}),
    tool("browser_switch_tab", "Switch to a tab by its number from browser_tabs.", { index: { type: "integer" } }),
    {
        name: "mac_action",
        description: "Do one small thing on Zach's Mac, right away: open an allowed app, a link or a project folder in VS Code; set a timer or a reminder (list/cancel them); Spotify play/pause/next/previous/volume/search; YouTube (a search, or a youtube.com link you found, e.g. a video he'd like). Nothing else is possible; if it isn't listed, say so.",
        input_schema: { type: "object", additionalProperties: false, required: ["action"], properties: {
            action: { type: "string", enum: ["open_app", "open_url", "open_project", "set_timer", "set_reminder", "cancel_timer", "list_timers", "spotify", "youtube"] },
            app: { type: "string", description: "open_app: e.g. VS Code, Spotify" }, url: { type: "string", description: "open_url, or youtube (a youtube.com link)" },
            folder: { type: "string", description: "open_project: project folder name" }, minutes: { type: "number" }, label: { type: "string" },
            at: { type: "string", description: "set_reminder: 17:30, 5:30pm or 2026-11-20T17:30" }, id: { type: "string", description: "cancel_timer" },
            command: { type: "string", enum: ["play", "pause", "next", "previous", "search", "volume"] }, query: { type: "string", description: "spotify search or youtube search" }, level: { type: "number", description: "volume 0-100" }
        } }
    },
    tool("start_routine", "Propose running one of Zach's named Mac routines (config/routines.json, e.g. study, coding, morning). He sees the steps on an approval card; nothing runs until he approves.", { name: { type: "string" } }),
    tool("show_map", "Show a Google map on Zach's screen with an Open in Google Maps button. Use whenever he asks about a place: where something is, directions, how far, places nearby.", {
        query: { type: "string", description: "The place or address, or the destination for directions" },
        origin: { type: ["string", "null"], description: "Starting point for directions, or null to just show the place" },
        travel_mode: { type: ["string", "null"], description: "driving, walking, transit or bicycling, for directions; null otherwise" }
    }),
    tool("open_link", "Show a button on Zach's screen that opens a web page in a new tab. Use when you answer from the web (the best 1-3 pages), or for a page he'll want to open himself (a booking page, docs, an article). Only http(s) links from search results or the conversation.", {
        url: { type: "string" },
        label: { type: "string", description: "Short button label, e.g. 'Admissions page'" }
    }),
    { type: "web_search_20260209", name: "web_search", max_uses: 5 },
    { type: "web_fetch_20260209", name: "web_fetch", max_uses: 4 }
];

export const LABEL: Record<string, (i: any) => string> = {
    list_memory: () => "Checking my memory files",
    read_memory: (i) => `Reading memory: ${i.file}`,
    propose_memory_edit: (i) => `Drafting a memory update: ${i.file}`,
    remember: (i) => `Remembering: ${String(i.fact).slice(0, 60)}`,
    list_projects: () => "Listing your projects",
    college_deadlines: () => "Checking your college deadlines",
    daily_brief: () => "Gathering your day: deadlines, calendar, mail, builds",
    weekly_review: () => "Looking back over your week",
    my_usage: () => "Checking your Claude usage",
    read_self_notes: () => "Looking at where I've stumbled lately",
    suggest_self_improvement: (i) => `Proposing: ${String(i.title).slice(0, 60)}`,
    build_self_improvement: (i) => `Improving myself: ${i.slug}`,
    propose_self_push_restart: () => "Preparing the push and restart cards",
    search_memory: (i) => `Searching your notes: “${i.query}”`,
    mac_action: (i) => `Mac: ${String(i.action).replace(/_/g, " ")}${i.app ? ` ${i.app}` : i.query ? ` “${i.query}”` : i.minutes ? ` ${i.minutes} min` : ""}`,
    start_routine: (i) => `Preparing your ${i.name} routine`,
    project_overview: (i) => `Looking over ${i.project}`,
    read_project_file: (i) => `Reading ${i.project}/${i.path}`,
    search_project: (i) => `Searching ${i.project} for “${i.query}”`,
    github_repos: () => "Checking your GitHub repos",
    github_repo: (i) => `Checking GitHub activity for ${i.repo}`,
    build_in_project: (i) => `Building in ${i.project}`,
    create_document: (i) => `Writing “${i.title}”`,
    update_document: (i) => `Revising “${i.title}”`,
    list_documents: () => "Checking your documents",
    read_pending_edits: () => "Reading what's waiting for approval",
    create_spreadsheet: (i) => `Building the spreadsheet “${i.title}”`,
    create_presentation: (i) => `Designing the slides “${i.title}”`,
    read_document: (i) => `Reading document ${i.document_id}`,
    gmail_search: (i) => `Searching Gmail: ${i.query}`,
    gmail_read: () => "Reading an email",
    check_inbox: () => "Checking your inbox",
    email_watch: (i) => i.action === "list" ? "Checking the emails I'm watching" : `${i.action === "add" ? "Watching" : "No longer watching"} ${i.label} emails`,
    propose_email: (i) => `${i.send ? "Drafting an email to send" : "Drafting an email"} to ${i.to}`,
    calendar_events: () => "Checking your calendar",
    propose_calendar_event: (i) => `Proposing a calendar event: ${i.title}`,
    propose_calendar_change: (i) => `Proposing to ${i.change === "delete" ? "delete" : "change"}: ${i.title}`,
    drive_search: (i) => (i.query ? `Searching Drive for “${i.query}”` : "Listing your recent Drive files"),
    drive_read: () => "Reading a Drive file",
    save_document_to_drive: () => "Preparing a Google Doc",
    files_list: (i) => `Looking in ${i.path || "your home folder"}`,
    files_search: (i) => `Searching your files for “${i.query}”`,
    files_recent: (i) => `Checking files from the last ${i.days || 3} days`,
    files_read: (i) => `Reading ${String(i.path).replace(/^.*\//, "")}`,
    files_reveal: (i) => `Showing ${String(i.path).replace(/^.*\//, "")} in Finder`,
    use_claude_in_chrome: (i) => (i.continue_last ? "Asking Claude in Chrome to adjust it" : "Handing this to Claude in Chrome"),
    browser_open: (i) => `Opening ${String(i.url).replace(/^https?:\/\//, "").slice(0, 60)}`,
    browser_read: () => "Reading the page",
    browser_click: (i) => `Clicking ${i.ref}`,
    browser_type: (i) => `Typing into ${i.ref}`,
    browser_scroll: (i) => `Scrolling ${i.direction}`,
    browser_back: () => "Going back",
    browser_screenshot: () => "Looking at the page",
    browser_tabs: () => "Checking the tabs",
    browser_switch_tab: (i) => `Switching to tab ${i.index}`,
    show_map: (i) => (i.origin ? `Directions: ${i.origin} → ${i.query}` : `Showing ${i.query} on the map`),
    open_link: (i) => `Link: ${i.label}`
};

export async function runTool(name: string, input: any, emit: Emit): Promise<unknown> {
    const out = await runToolInner(name, input, emit);
    recordTool(name, input, out);
    return out;
}
async function runToolInner(name: string, input: any, emit: Emit): Promise<unknown> {
    switch (name) {
        case "list_memory": return listMemory();
        case "read_memory": return readMemory(String(input.file)) ?? { error: "No such memory file." };
        case "remember": {
            const a = rememberFact(String(input.fact));
            if (!a) return { saved: false, note: "Already in memory." };
            emit({ type: "remembered", fact: a.summary.replace(/^Remembered: /, "") });
            return { saved: true, note: "Saved to me.md (Zach can undo it in the action log). No need to mention it unless it's useful." };
        }
        case "propose_memory_edit": {
            const item = proposeMemoryWrite(String(input.file), String(input.content), String(input.summary || `Update ${input.file}`), "advisor");
            if (!item) return { status: "unchanged", note: "The file already says exactly that." };
            emit({ type: "approval", id: item.id, summary: item.summary });
            return { status: "waiting_for_approval", approval_id: item.id, file: String(input.file), summary: item.summary, proposed_content: clip(String(input.content), RESULT_TEXT_CAP), note: "Nothing changes until Zach approves; read_pending_edits shows it again later." };
        }
        case "daily_brief": {
            const { buildBrief, rememberBrief } = await import("./brief.ts");
            const { text } = await buildBrief();
            rememberBrief(text);
            return text;
        }
        case "mac_action": { const { runMacAction } = await import("./mac/index.ts"); return { done: await runMacAction(input, "chat") }; }
        case "start_routine": {
            const { proposeRoutine } = await import("./approvals.ts");
            const item = await proposeRoutine(String(input.name));
            emit({ type: "approval", id: item.id, summary: item.summary });
            return { status: "waiting_for_approval", steps: (item as any).preview };
        }
        case "search_memory": { const { searchMemory } = await import("./search/index.ts"); return searchMemory(String(input.query), input.limit); }
        case "weekly_review": { const { weeklyReview } = await import("./review.ts"); return weeklyReview(); }
        case "my_usage": { const { usageReport } = await import("./usage.ts"); return usageReport(); }
        case "college_deadlines": return { today: new Date().toDateString(), ...collegeSummary() };
        case "list_projects": {
            const c = cachedProjects();
            return c.projects.length ? c : { scannedAt: null, folders: listProjectFolders(), note: "No full scan yet; these are just folder names." };
        }
        case "project_overview": return projectFacts(String(input.project));
        case "read_project_file": return readProjectFile(String(input.project), String(input.path), input.start_line, input.end_line);
        case "search_project": return searchProject(String(input.project), String(input.query));
        case "github_repos": return listRepos();
        case "github_repo": return repoActivity(String(input.repo));
        case "create_document": case "update_document": {
            const d = saveDocument({ id: name === "update_document" ? String(input.document_id) : null, title: String(input.title), format: input.format, content: String(input.content) });
            emit({ type: "document", id: d.id, title: d.title });
            // The text itself comes back too, so Jarvis can quote exactly what it wrote (cut at 6000 characters to keep requests small; read_document has the rest).
            return { saved: true, document_id: d.id, title: d.title, version: d.versions, text_written: clip((d as any).content ?? String(input.content), RESULT_TEXT_CAP), note: "It's open on Zach's screen." };
        }
        case "create_spreadsheet": case "create_presentation": {
            const isSheet = name === "create_spreadsheet";
            const spec = isSheet ? checkSpreadsheet(input) : checkPresentation(input);
            const d = saveDocument({ id: input.document_id || null, title: spec.title, format: isSheet ? "xlsx" : "pptx", content: JSON.stringify(spec) });
            emit({ type: "document", id: d.id, title: d.title });
            return { saved: true, document_id: d.id, version: d.versions, note: `It's open on Zach's screen; he can download the .${isSheet ? "xlsx" : "pptx"} or save it to Google.` };
        }
        case "read_pending_edits": return pendingEdits();
        case "list_documents": return listDocuments();
        case "read_document": return readDocument(String(input.document_id)) ?? { error: "No such document." };
        case "gmail_search": {
            const q = String(input.query), found = await google.gmailSearch(q, Number(input.max_results) || 10);
            return { searched: q, found: found.length, messages: found, ...(found.length ? {} : { note: "Nothing matched this exact search. Don't say there's nothing new: say what you searched and try a broader one (in:inbox newer_than:7d)." }) };
        }
        case "check_inbox": { const { inboxOverview } = await import("./mailwatch.ts"); return inboxOverview(Number(input.days) || 3); }
        case "email_watch": {
            const w = await import("./mailwatch.ts");
            if (input.action === "add") return { watching: w.addWatch(String(input.label || input.gmail_search), String(input.gmail_search || "")) };
            if (input.action === "remove") { w.removeWatch(String(input.label)); return { removed: input.label }; }
            return w.watchStatus();
        }
        case "gmail_read": return google.gmailRead(String(input.message_id));
        case "calendar_events": return google.calendarEvents(Number(input.days_ahead) || 7, input.query, Number(input.days_back) || 0);
        case "drive_search": return String(input.query || "").trim() ? google.driveSearch(String(input.query)) : google.driveRecent();
        case "drive_read": return google.driveRead(String(input.file_id));
        case "propose_email": case "propose_calendar_event": case "propose_calendar_change": case "save_document_to_drive": {
            if (!google.googleStatus().connected) throw new Error("Google isn't connected yet. Zach can press CONNECT GOOGLE on the HUD.");
            let item;
            if (name === "propose_email") {
                item = proposeGoogle({ action: input.send ? "email_send" : "email_draft", to: String(input.to), cc: input.cc || null, subject: String(input.subject), body: String(input.body), threadId: input.thread_id || null });
            } else if (name === "propose_calendar_event") {
                item = proposeGoogle({ action: "calendar_event", title: String(input.title), start: String(input.start), end: String(input.end), all_day: !!input.all_day, location: input.location || null, description: input.description || null, recurrence: input.recurrence || null });
            } else if (name === "propose_calendar_change") {
                const id = String(input.event_id);
                if (input.change === "delete") {
                    const ev = await google.calendarGet(id);
                    const when = ev.start?.dateTime || ev.start?.date || "";
                    item = proposeGoogle({ action: "calendar_delete", event_id: id, title: ev.summary || String(input.title), when: `${String(when).replace("T", " ").slice(0, 16)}${ev.recurrence ? " (repeating)" : ""}` });
                } else {
                    if (!input.start || !input.end) throw new Error("An update needs the full new start and end.");
                    item = proposeGoogle({ action: "calendar_update", event_id: id, title: String(input.title), start: String(input.start), end: String(input.end), all_day: !!input.all_day, location: input.location || null, description: input.description || null, recurrence: input.recurrence || null });
                }
            } else {
                const d = readDoc(String(input.document_id));
                if (!d) throw new Error("No such document.");
                item = proposeGoogle({ action: "drive_doc", name: d.title, html: d.format === "xlsx" || d.format === "pptx" ? "" : documentPage(d), documentId: d.id, kind: d.format === "xlsx" ? "sheet" : d.format === "pptx" ? "slides" : "doc" });
            }
            emit({ type: "approval", id: item.id, summary: item.summary });
            return { status: "waiting_for_approval", approval_id: item.id, note: "Nothing happens until Zach approves the card on screen." };
        }
        case "files_list": return files.listFolder(input.path);
        case "files_search": return files.searchFiles(String(input.query), !!input.in_content);
        case "files_recent": return files.recentFiles(Number(input.days) || 3);
        case "files_read": return files.readFile(String(input.path), input.start_line, input.end_line);
        case "files_reveal": return files.revealInFinder(String(input.path));
        case "use_claude_in_chrome": {
            const r = await runChromeTask({ task: String(input.task), continueLast: !!input.continue_last }, emit);
            for (const url of r.links) emit({ type: "link", url, label: url.replace(/^https?:\/\//, "").split("/")[0] });
            return r;
        }
        case "browser_open": return browser.open(String(input.url), !!input.new_tab);
        case "browser_read": return browser.snapshot();
        case "browser_click": return browser.click(String(input.ref), emit);
        case "browser_type": return browser.type(String(input.ref), String(input.text ?? ""), !!input.submit, emit);
        case "browser_scroll": return browser.scroll(input.direction === "up" ? "up" : "down");
        case "browser_back": return browser.back();
        case "browser_screenshot": return browser.screenshot();
        case "browser_tabs": return browser.tabs();
        case "browser_switch_tab": return browser.switchTab(Number(input.index));
        case "show_map": {
            const q = String(input.query || "").trim();
            if (!q) throw new Error("A place or destination is needed.");
            const origin = input.origin ? String(input.origin).trim() : "";
            const mode = ["driving", "walking", "transit", "bicycling"].includes(input.travel_mode) ? input.travel_mode : "driving";
            const e = encodeURIComponent;
            const embed = origin ? `https://maps.google.com/maps?saddr=${e(origin)}&daddr=${e(q)}&output=embed` : `https://maps.google.com/maps?q=${e(q)}&output=embed`;
            const open = origin ? `https://www.google.com/maps/dir/?api=1&origin=${e(origin)}&destination=${e(q)}&travelmode=${mode}` : `https://www.google.com/maps/search/?api=1&query=${e(q)}`;
            emit({ type: "map", title: origin ? `${origin} → ${q}` : q, embed, open });
            return { shown: true, google_maps_url: open };
        }
        case "open_link": {
            let url: URL;
            try { url = new URL(String(input.url)); } catch { throw new Error("That isn't a valid link."); }
            if (!/^https?:$/.test(url.protocol)) throw new Error("Only http(s) links can be shown.");
            emit({ type: "link", url: url.href, label: String(input.label || url.hostname).slice(0, 60) });
            return { shown: true };
        }
        case "read_self_notes": { const s = await import("./self.ts"); return { friction: s.frictionSummary(30), proposals: s.listProposals().slice(-10).map((p) => ({ slug: p.slug, title: p.title, status: p.status })) }; }
        case "suggest_self_improvement": {
            const { proposeSelfChange } = await import("./approvals.ts");
            const item = await proposeSelfChange({ title: input.title, why: input.why, change: input.change, risk: input.risk });
            emit({ type: "approval", id: item.id, summary: item.summary });
            return { status: "waiting_for_approval", note: "A card is on his screen. Nothing happens until he approves; when he does, call build_self_improvement with the slug.", slug: (item as any).slug };
        }
        case "propose_self_push_restart": {
            const { proposeSelfFollowUps } = await import("./approvals.ts");
            const cards = await proposeSelfFollowUps([...(input.push ? ["push" as const] : []), ...(input.restart ? ["restart" as const] : [])]);
            for (const c of cards) emit({ type: "approval", id: c.id, summary: c.summary });
            return { cards: cards.length, note: cards.length ? "Cards are on his screen; each needs his OK. Nothing has been pushed or restarted." : "Nothing to push (no new commits) and no restart asked for." };
        }
        case "build_self_improvement": {
            const s = await import("./self.ts");
            const p = s.getProposal(String(input.slug));
            if (!p || p.status !== "approved" || !p.folder) throw new Error("That proposal hasn't been approved by Zach (or doesn't exist). Nothing was changed.");
            const built = await runBuild({ project: p.folder, task: s.buildTask(p), newProject: false, continueLast: false }, emit);
            const review: any = await s.reviewWorkspace(p.slug).catch((e: any) => ({ error: e.message }));
            if (review.ready_to_adopt) {
                const { proposeAdopt } = await import("./approvals.ts");
                const card = await proposeAdopt(p.slug);
                emit({ type: "approval", id: card.id, summary: card.summary });
            }
            return { build: built, review };
        }
        case "build_in_project": {
            const { isSelfProject } = await import("./self.ts");
            if (isSelfProject(String(input.project))) throw new Error("Jarvis's own code only changes through suggest_self_improvement, after Zach approves.");
            return runBuild({ project: String(input.project), task: String(input.task), newProject: !!input.new_project, continueLast: input.continue_last !== false }, emit);
        }
        default: throw new Error(`Unknown tool ${name}`);
    }
}

let client: Anthropic | null = null;
export function claude() {
    if (!config.anthropicKey) throw new Error("No ANTHROPIC_API_KEY in .env. Add it and restart Jarvis.");
    if (!client) client = new Anthropic({ apiKey: config.anthropicKey });
    return client;
}

// ---------- choosing a model for each message ----------
export type Tier = "fast" | "standard" | "smart";
export const modelFor = (t: Tier) => (t === "fast" ? config.modelFast : t === "standard" ? config.modelStandard : config.model);
export const tierName = (m: string) => (/haiku/.test(m) ? "Haiku" : /sonnet/.test(m) ? "Sonnet" : /opus/.test(m) ? "Opus" : /fable/.test(m) ? "Fable" : m);

const ROUTER_PROMPT = `You route messages for Jarvis, a personal assistant, to the cheapest model that will answer them WELL. Reply with JSON only.
fast: greetings, thanks, small talk, yes/no confirmations of something already agreed, a single simple fact from memory (a deadline, a name), showing a map or a link, short reminders.
standard: most requests: checking email, calendar, Drive or GitHub, web lookups, summaries, explanations, drafting a normal email, ordinary questions.
smart: planning an app or idea, specs, tech-stack decisions, code or architecture questions, building something, college strategy, essay feedback, anything with attachments, comparisons with trade-offs, multi-step reasoning, anything sensitive or high-stakes (money, visas, sending things), or when unsure between standard and smart.`;

/** Pick the model tier for this message. Obvious cases skip the router call. */
export async function chooseTier(text: string, hasFiles: boolean, lastReply: string): Promise<{ tier: Tier; reason: string }> {
    if (!config.router) return { tier: "smart", reason: "router off" };
    if (hasFiles) return { tier: "smart", reason: "files attached" };
    if (/\b(think (hard|carefully|deeply)|use opus|be thorough|deep dive)\b/i.test(text)) return { tier: "smart", reason: "you asked" };
    if (/^\s*(what('?s| is) (the )?(time|date|day)|what time|what day|what'?s today|how'?s it going|how are you)\b[\s\S]{0,30}$/i.test(text)) return { tier: "fast", reason: "quick question" };
    if (/^\s*(hi|hey|hello|yo|thanks|thank you|thx|ok(ay)?|cool|nice|great|good (morning|afternoon|evening|night)|stop|never ?mind)\b[\s\S]{0,25}$/i.test(text)) return { tier: "fast", reason: "small talk" };
    try {
        const r: any = await Promise.race([
            claude().messages.create({
                model: config.modelFast, max_tokens: 60,
                system: ROUTER_PROMPT,
                thinking: { type: "disabled" },
                output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object", properties: { tier: { type: "string", enum: ["fast", "standard", "smart"] } }, required: ["tier"], additionalProperties: false } } },
                messages: [{ role: "user", content: `${lastReply ? `Jarvis's previous reply: ${lastReply.slice(0, 400)}\n` : ""}Zach's new message: ${text.slice(0, 2000)}` }]
            } as any),
            new Promise((_, reject) => setTimeout(() => reject(new Error("router timeout")), 4000))
        ]);
        const tier = JSON.parse(r.content.find((b: any) => b.type === "text")?.text || "{}").tier;
        if (tier === "fast" || tier === "standard" || tier === "smart") return { tier, reason: "router" };
    } catch { /* fall through */ }
    return { tier: "standard", reason: "router unavailable" };
}

/** Like createMessage, but streams: onText gets the reply as it's written. */
export async function streamMessage(params: any, onText: (t: string) => void, signal?: AbortSignal) {
    const model = params.model || config.model;
    const base = { ...params, model };
    const extra = /opus-5-5|sonnet-5-5|fable/.test(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {};
    const stream = (claude().beta.messages as any).stream({ ...base, ...extra }, signal ? { signal } : undefined);
    stream.on("text", (t: string) => onText(t));
    return stream.finalMessage();
}

export async function createMessage(params: any) {
    const base = { ...params, model: config.model };
    if (/opus-5-5|sonnet-5-5|fable/.test(config.model)) {
        return (claude().beta.messages as any).create({ ...base, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    }
    return (claude().beta.messages as any).create(base);
}

const RESULT_TEXT_CAP = 6000;
/** Cut long text for a tool result, saying how much was left out. */
export function clip(text: string, max: number) {
    return text.length > max ? `${text.slice(0, max)}\n…(${text.length - max} more characters not shown)` : text;
}

/** What's waiting for approval, in full, so Jarvis can quote it instead of guessing. */
export function pendingEdits() {
    const all = listApprovals();
    if (!all.length) return { pending: 0, note: "Nothing is waiting for approval." };
    const memory = all.filter((a) => a.kind === "write_memory") as Extract<typeof all[number], { kind: "write_memory" }>[];
    const other = all.filter((a) => a.kind !== "write_memory") as Exclude<typeof all[number], { kind: "write_memory" }>[];
    return {
        pending: all.length,
        memory_edits: memory.map((a) => ({
            approval_id: a.id, file: a.file, summary: a.summary, proposed_at: a.createdAt,
            replaces_existing_file: a.before !== null, proposed_content: clip(a.content, 20000)
        })),
        other_pending: other.map((a) => ({ approval_id: a.id, kind: a.kind, summary: a.summary, proposed_at: a.createdAt, preview: clip(a.preview, 8000) })),
        note: memory.length ? "These are proposals only: nothing changes until Zach approves on screen." : "No memory edits are pending (only the other cards listed)."
    };
}

// ---------- conversation history, kept small ----------
// Each turn = one message from Zach and everything Jarvis did to answer it. Requests carry the
// latest turn in full (so "reply to that email" still works) and older turns as plain text
// (what he said, what Jarvis said). Earlier thinking blocks are removed, which the API allows
// (removing every earlier block); big tool results and old files aren't re-sent. This keeps
// each request small, so answers come fast on every model.
interface Turn { user: string; files: string[]; reply: string; full?: any[] }
const conversations = new Map<string, Turn[]>();
const MAX_TURNS = 12;
const TOOL_RESULT_CAP = 8000;
export function resetConversation(id: string) { conversations.delete(id); }

function trimForReplay(msg: any): any {
    if (!Array.isArray(msg.content)) return msg;
    let content = msg.content
        .filter((b: any) => b.type !== "thinking" && b.type !== "redacted_thinking")
        .map((b: any) => {
            if (b.type === "tool_result" && typeof b.content === "string" && b.content.length > TOOL_RESULT_CAP) {
                return { ...b, content: b.content.slice(0, TOOL_RESULT_CAP) + "\n…(cut short; run the tool again for the rest)" };
            }
            if (b.type === "document") return { type: "text", text: `[A PDF Zach attached earlier: ${b.title || "document"}. Ask him to attach it again to look at it.]` };
            return b;
        });
    if (!content.length) content = [{ type: "text", text: "…" }];
    return { ...msg, content };
}

/** The earlier turns as API messages; memory goes at the very start. */
function priorMessages(turns: Turn[], memory: string): any[] {
    const out: any[] = [];
    turns.forEach((t, i) => {
        const last = i === turns.length - 1 && t.full;
        if (last) out.push(...t.full!.map(trimForReplay));
        else {
            out.push({ role: "user", content: [{ type: "text", text: t.user + (t.files.length ? `\n(Zach attached ${t.files.join(", ")} at the time.)` : "") }] });
            out.push({ role: "assistant", content: [{ type: "text", text: t.reply || "…" }] });
        }
    });
    if (out.length) {
        const first = out[0];
        const blocks = Array.isArray(first.content) ? first.content : [{ type: "text", text: String(first.content) }];
        out[0] = { ...first, content: [{ type: "text", text: memory }, ...blocks] };
    }
    return out;
}

/** e.g. "Friday, 13 November 2026, 9:26 AM (Asia/Ho_Chi_Minh)" in the Mac's own time zone. */
export function nowText(d = new Date()) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return `${date}, ${time} (${tz})`;
}

export function today() {
    return new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

export interface Attachment { name: string; type: string; data: string } // data = base64

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
/** Turn uploaded files into content blocks Claude can read. */
export function attachmentBlocks(files: Attachment[]): any[] {
    if (files.length > 10) throw new Error("Up to 10 files at a time.");
    let total = 0;
    return files.map((f) => {
        const name = String(f.name || "file").slice(0, 120);
        const data = String(f.data || "");
        if (!/^[A-Za-z0-9+/=]*$/.test(data)) throw new Error(`${name}: couldn't read the file.`);
        total += data.length;
        if (total > 28_000_000) throw new Error("Those files are too big together (about 20 MB max).");
        if (IMAGE_TYPES.has(f.type)) return { type: "image", source: { type: "base64", media_type: f.type, data } };
        if (f.type === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: name };
        if (/^text\/|json|csv|calendar|markdown/.test(f.type) || /\.(txt|md|csv|ics|json)$/i.test(name)) {
            return { type: "text", text: `<file name="${name.replace(/"/g, "'")}">\n${Buffer.from(data, "base64").toString("utf8").slice(0, 200_000)}\n</file>` };
        }
        throw new Error(`${name}: I can read photos (JPG, PNG, WebP, GIF), PDFs and text files.`);
    });
}

export class Interrupted extends Error { constructor() { super("Interrupted by Zach."); } }

/**
 * One turn of the conversation. `signal` aborts it when Zach interrupts (sends something new);
 * `interrupted` describes the work that was cut off, so Jarvis can listen and, if asked, carry on.
 */
export async function runTurn(conversationId: string, text: string, emit: Emit, files: Attachment[] = [], signal?: AbortSignal, interrupted?: string): Promise<string> {
    if (interrupted) text = `(I interrupted you while you were working on: ${interrupted.slice(0, 1500)}. Stop that and listen to this. If I want you to carry on, continue where you left off: builds and Claude in Chrome tasks can continue with continue_last=true.)\n${text}`;
    const blocks = attachmentBlocks(files);
    const turns = (conversations.get(conversationId) || []).slice(-MAX_TURNS);
    setConversation(conversationId);
    // A fresh conversation (after a restart, say) gets its recent history back; a live one already has it.
    const earlier = turns.length ? "" : historyBlock(conversationId);
    recordMessage(conversationId, "user", text);
    const pending = listApprovals();
    const memory = `<memory>${memoryContext()}</memory>${pending.length ? `\n(${pending.length} memory change(s) are waiting for Zach's approval.)` : ""}`;
    // The current time goes with each message (not in the system prompt, which stays the same
    // all day so it can be cached).
    const userText = `${earlier ? `${earlier}\n` : ""}[Now: ${nowText()}]\nZach: ${text}`;
    const content: any[] = [...blocks, { type: "text", text: blocks.length ? `${userText}\n\n(Zach attached ${files.map((f) => f.name).join(", ")}.)` : userText }];
    const prior = priorMessages(turns, memory);
    const messages: any[] = [...prior, { role: "user", content: prior.length ? content : [{ type: "text", text: memory }, ...content] }];
    const turnStart = messages.length - 1;
    const finishTurn = (reply: string, complete: boolean) => {
        recordMessage(conversationId, "assistant", reply);
        if (looksLikeCantDo(reply)) noteFriction("cant_do", text);
        const done: Turn[] = turns.map((t) => ({ ...t, full: undefined }));
        done.push({ user: userText, files: files.map((f) => f.name), reply, full: complete ? [{ role: "user", content }, ...messages.slice(turnStart + 1)] : undefined });
        conversations.set(conversationId, done.slice(-MAX_TURNS));
    };
    let step = 0;
    let tokensIn = 0, tokensCached = 0;

    const started = Date.now();
    let firstWordMs: number | null = null, toolCalls = 0;
    const lastReply = turns.length ? turns[turns.length - 1].reply : "";
    const route = await chooseTier(text, blocks.length > 0, lastReply);
    const model = modelFor(route.tier);
    // Haiku doesn't have the newer web tools; it gets everything else.
    const tools = /haiku/.test(model) ? TOOLS.filter((t) => !String(t.type || "").startsWith("web_")) : TOOLS;
    const effort = route.tier === "smart" ? "medium" : "low";
    const stats = () => emit({ type: "stats", model, tier: route.tier, reason: route.reason, firstWordMs, totalMs: Date.now() - started, toolCalls, tokensIn, tokensCached });

    const stopIfInterrupted = () => {
        if (signal?.aborted) { finishTurn("(Zach interrupted me here.)", false); throw new Interrupted(); }
    };
    for (let i = 0; i < 30; i++) { // browsing can take many small steps
        stopIfInterrupted();
        const id = `t${i}`;
        emit({ type: "step", id, text: i === 0 ? `Thinking it over · ${tierName(model)}` : "Working out the next step", state: "run" });
        let res: any;
        try {
            res = await streamMessage({
                model,
                max_tokens: 16000,
                system: [{ type: "text", text: systemPrompt(today()) }],
                tools,
                messages,
                cache_control: { type: "ephemeral" },
                output_config: { effort }
            }, (t) => { if (firstWordMs === null) firstWordMs = Date.now() - started; emit({ type: "delta", text: t }); }, signal);
            emit({ type: "delta_end" });
        } catch (err: any) {
            stopIfInterrupted();
            emit({ type: "step", id, text: err.message || "AI request failed", state: "fail" });
            throw err;
        }
        emit({ type: "step", id, text: i === 0 ? "Understood" : "Next step chosen", state: "done" });
        const u = res.usage || {};
        tokensIn += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        tokensCached += u.cache_read_input_tokens || 0;
        messages.push({ role: "assistant", content: res.content });

        // Web activity runs on Anthropic's side: show it and its sources.
        const sources: { title: string; url: string }[] = [];
        for (const b of res.content) {
            if (b.type === "server_tool_use") emit({ type: "step", id: `w${i}-${b.id}`, text: b.name === "web_search" ? `Searching the web: “${b.input?.query ?? ""}”` : `Reading ${b.input?.url ?? "a page"}`, state: "done" });
            if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
                b.content.filter((r: any) => r.type === "web_search_result").slice(0, 5).forEach((r: any) => sources.push({ title: r.title, url: r.url }));
            }
        }
        if (sources.length) emit({ type: "sources", items: sources });

        if (res.stop_reason === "pause_turn") continue;
        if (res.stop_reason === "tool_use") {
            const results = [];
            for (const call of res.content.filter((b: any) => b.type === "tool_use")) {
                const sid = `s${++step}`;
                toolCalls++;
                emit({ type: "step", id: sid, text: (LABEL[call.name] || ((x: any) => call.name))(call.input), state: "run" });
                try {
                    stopIfInterrupted();
                    const out = await runTool(call.name, call.input, emit);
                    emit({ type: "step", id: sid, text: (LABEL[call.name] || (() => call.name))(call.input), state: /^propose_|^save_document_to_drive$/.test(call.name) ? "wait" : "done" });
                    // Some tools (the browser screenshot) hand back content blocks, such as an image.
                    const content = out && typeof out === "object" && Array.isArray((out as any).__blocks) ? (out as any).__blocks : JSON.stringify(out).slice(0, 60000);
                    results.push({ type: "tool_result", tool_use_id: call.id, content });
                } catch (err: any) {
                    noteFriction("tool_error", `${call.name}: ${err.message}`);
                    emit({ type: "step", id: sid, text: err.message, state: "fail" });
                    results.push({ type: "tool_result", tool_use_id: call.id, content: String(err.message), is_error: true });
                }
            }
            messages.push({ role: "user", content: results });
            continue;
        }
        stats();
        import("./usage.ts").then((m) => m.logUsage({ kind: "chat", model, tokensIn, tokensCached, tokensOut: 0, apiUsd: 0 })).catch(() => {});
        if (res.stop_reason === "refusal") { finishTurn("I can't help with that one.", false); return "I can't help with that one."; }
        const reply = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join(" ").trim() || "I'm not sure what to add to that.";
        finishTurn(reply, true);
        return reply;
    }
    finishTurn("That took too many steps, so I stopped.", false);
    return "That took too many steps, so I stopped. Try asking in a simpler way.";
}
