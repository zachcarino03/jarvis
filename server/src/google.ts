// Google: Gmail, Calendar and Drive for Zach's own account.
// Sign-in is OAuth on this Mac (the browser comes back to 127.0.0.1); the token is kept in
// data/google-token.json (gitignored, readable only by you). Reading is free; anything that
// sends, creates or changes something goes through an approval card (approvals.ts).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";

export const SCOPES = [
    "openid", "email",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.compose",   // drafts and sending (only after approval)
    "https://www.googleapis.com/auth/calendar.events", // read events, add them (after approval)
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.file"       // files Jarvis creates (after approval)
];

const TOKEN_FILE = () => path.join(config.dataDir, "google-token.json");
const redirectUri = () => `http://127.0.0.1:${config.port}/api/google/callback`;
interface Token { access_token: string; refresh_token?: string; expires_at: number; email?: string }

export const googleConfigured = () => !!(config.googleClientId && config.googleClientSecret);
function loadToken(): Token | null { try { return JSON.parse(fs.readFileSync(TOKEN_FILE(), "utf8")); } catch { return null; } }
function saveToken(t: Token) { fs.writeFileSync(TOKEN_FILE(), JSON.stringify(t, null, 2), { mode: 0o600 }); }

export function googleStatus() {
    const t = loadToken();
    return { configured: googleConfigured(), connected: !!t?.refresh_token, email: t?.email ?? null };
}

// ---------- sign-in ----------
const pending = new Map<string, { verifier: string; at: number }>();

export function authUrl() {
    if (!googleConfigured()) throw new Error("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env first (see README).");
    const state = crypto.randomBytes(16).toString("hex");
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
    pending.set(state, { verifier, at: Date.now() });
    const q = new URLSearchParams({
        client_id: config.googleClientId, redirect_uri: redirectUri(), response_type: "code",
        scope: SCOPES.join(" "), access_type: "offline", prompt: "consent", state,
        code_challenge: challenge, code_challenge_method: "S256"
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function finishSignIn(code: string, state: string) {
    const p = pending.get(state);
    if (!p) throw new Error("That sign-in link expired. Press CONNECT GOOGLE again.");
    pending.delete(state);
    const r = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: config.googleClientId, client_secret: config.googleClientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code", code_verifier: p.verifier })
    });
    const j: any = await r.json();
    if (!r.ok || !j.refresh_token) throw new Error(j.error_description || j.error || "Google didn't return a sign-in token.");
    const t: Token = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 };
    saveToken(t);
    const me: any = await gfetch("https://gmail.googleapis.com/gmail/v1/users/me/profile").catch(() => null);
    if (me?.emailAddress) saveToken({ ...t, email: me.emailAddress });
}

export async function disconnect() {
    const t = loadToken();
    if (t?.refresh_token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh_token)}`, { method: "POST" }).catch(() => {});
    fs.rmSync(TOKEN_FILE(), { force: true });
}

async function accessToken(): Promise<string> {
    const t = loadToken();
    if (!t?.refresh_token) throw new Error("Google isn't connected. Press CONNECT GOOGLE on the HUD.");
    if (Date.now() < t.expires_at) return t.access_token;
    const r = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: config.googleClientId, client_secret: config.googleClientSecret, refresh_token: t.refresh_token, grant_type: "refresh_token" })
    });
    const j: any = await r.json();
    if (!r.ok) {
        if (j.error === "invalid_grant") throw new Error("Google sign-in expired. Press CONNECT GOOGLE again (see README if this happens every week).");
        throw new Error(j.error_description || "Couldn't refresh the Google sign-in.");
    }
    saveToken({ ...t, access_token: j.access_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 });
    return j.access_token;
}

export async function gfetch(url: string, init: RequestInit & { raw?: boolean } = {}): Promise<any> {
    const r = await fetch(url, { ...init, headers: { ...(init.headers as any), Authorization: `Bearer ${await accessToken()}` } });
    if (r.status === 204) return null;
    if (!r.ok) {
        const j: any = await r.json().catch(() => ({}));
        throw new Error(`Google: ${j.error?.message || r.statusText}`);
    }
    return init.raw ? r.text() : r.json();
}

// ---------- Gmail ----------
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const header = (m: any, name: string) => m.payload?.headers?.find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

export async function gmailSearch(query: string, max = 10) {
    const list = await gfetch(`${GMAIL}/messages?${new URLSearchParams({ q: query, maxResults: String(Math.min(25, Math.max(1, max))) })}`);
    const ids: string[] = (list.messages || []).map((m: any) => m.id);
    const meta = await Promise.all(ids.map((id) =>
        gfetch(`${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`)));
    return meta.map((m) => ({ id: m.id, threadId: m.threadId, from: header(m, "From"), to: header(m, "To"), subject: header(m, "Subject"), date: header(m, "Date"), snippet: m.snippet, unread: (m.labelIds || []).includes("UNREAD") }));
}

function bodyText(part: any): string {
    if (!part) return "";
    if (part.mimeType === "text/plain" && part.body?.data) return b64(part.body.data);
    if (part.parts) {
        const plain = part.parts.map(bodyText).find((t: string) => t.trim());
        if (plain) return plain;
    }
    if (part.mimeType === "text/html" && part.body?.data) {
        return b64(part.body.data).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n");
    }
    return "";
}

export async function gmailRead(id: string) {
    if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error("Bad message id.");
    const m = await gfetch(`${GMAIL}/messages/${id}?format=full`);
    const attachments: string[] = [];
    const walk = (p: any) => { if (p?.filename) attachments.push(p.filename); (p?.parts || []).forEach(walk); };
    walk(m.payload);
    const full = withoutQuotedReply(bodyText(m.payload).trim());
    const body = full.length > 8000 ? full.slice(0, 8000) + "\n…(the rest is cut to save usage; ask for it if needed)" : full;
    return { id, threadId: m.threadId, from: header(m, "From"), to: header(m, "To"), cc: header(m, "Cc"), subject: header(m, "Subject"), date: header(m, "Date"), body, attachments };
}

/** Drop the quoted earlier emails under a reply ("On … wrote:" and "> " lines): Claude only needs the new part. */
export function withoutQuotedReply(text: string): string {
    const lines = text.split("\n");
    const cut = lines.findIndex((l, i) => i > 0 && (/^On .{6,200}wrote:\s*$/.test(l.trim()) || /^-{2,} ?Original Message ?-{2,}$/i.test(l.trim()) || /^From: .+$/.test(l.trim()) && /^(Sent|Date): /.test((lines[i + 1] || "").trim())));
    const kept = (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !/^>/.test(l.trim()));
    return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export function checkAddresses(list: string) {
    const all = list.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    for (const a of all) {
        const addr = a.match(/<([^>]+)>$/)?.[1] ?? a;
        if (!EMAIL.test(addr)) throw new Error(`"${a}" isn't an email address.`);
    }
    return all.join(", ");
}

export function rawEmail(e: { to: string; cc?: string; subject: string; body: string; inReplyTo?: string }) {
    const enc = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);
    const lines = [`To: ${checkAddresses(e.to)}`];
    if (e.cc) lines.push(`Cc: ${checkAddresses(e.cc)}`);
    lines.push(`Subject: ${enc(e.subject.replace(/[\r\n]+/g, " "))}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64");
    if (e.inReplyTo) lines.push(`In-Reply-To: ${e.inReplyTo}`, `References: ${e.inReplyTo}`);
    const msg = lines.join("\r\n") + "\r\n\r\n" + Buffer.from(e.body).toString("base64").replace(/.{76}/g, "$&\r\n");
    return Buffer.from(msg).toString("base64url");
}

export async function gmailDraft(e: { to: string; cc?: string; subject: string; body: string; threadId?: string }) {
    const d = await gfetch(`${GMAIL}/drafts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: { raw: rawEmail(e), threadId: e.threadId } }) });
    return { draftId: d.id as string };
}
export async function gmailSend(e: { to: string; cc?: string; subject: string; body: string; threadId?: string }) {
    const m = await gfetch(`${GMAIL}/messages/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw: rawEmail(e), threadId: e.threadId }) });
    return { messageId: m.id as string };
}
export const gmailDeleteDraft = (id: string) => gfetch(`${GMAIL}/drafts/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------- Calendar ----------
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export async function calendarEvents(daysAhead = 7, query?: string | null, daysBack = 0) {
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - Math.max(0, daysBack));
    const to = new Date(); to.setHours(23, 59, 59, 0); to.setDate(to.getDate() + Math.min(365, Math.max(0, daysAhead)));
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "50" });
    if (query) q.set("q", query);
    const r = await gfetch(`${CAL}?${q}`);
    return (r.items || []).map((e: any) => ({ id: e.id, recurringEventId: e.recurringEventId || null, title: e.summary || "(no title)", start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, allDay: !!e.start?.date, location: e.location || null, link: e.htmlLink }));
}

export interface EventInput { title: string; start: string; end: string; all_day: boolean; location?: string | null; description?: string | null; recurrence?: string | null }

/** "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270601" (with or without "RRULE:") → a safe RRULE line. */
export function rrule(r: string | null | undefined): string[] | undefined {
    if (!r || !r.trim()) return undefined;
    const rule = r.trim().replace(/^RRULE:/i, "");
    if (!/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/i.test(rule)) throw new Error(`"${r}" isn't a repeat rule I understand (example: FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270601).`);
    return [`RRULE:${rule.toUpperCase()}`];
}

function eventBody(e: EventInput) {
    const tz = localTimeZone();
    const when = (s: string) => (e.all_day ? { date: s.slice(0, 10) } : { dateTime: s.length === 16 ? s + ":00" : s, timeZone: tz });
    return { summary: e.title, location: e.location || undefined, description: e.description || undefined, start: when(e.start), end: when(e.end), recurrence: rrule(e.recurrence) };
}

export async function calendarAdd(e: EventInput) {
    const r = await gfetch(CAL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(eventBody(e)) });
    return { eventId: r.id as string, link: r.htmlLink as string };
}
export const calendarGet = (id: string) => gfetch(`${CAL}/${encodeURIComponent(id)}`);
/** Change an event; returns what it looked like before, so it can be undone. */
export async function calendarUpdate(id: string, e: EventInput) {
    const before = await calendarGet(id);
    const r = await gfetch(`${CAL}/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(eventBody(e)) });
    return { before, link: r.htmlLink as string };
}
const KEEP = ["summary", "location", "description", "start", "end", "recurrence", "colorId", "reminders", "transparency", "visibility", "attendees"];
const pick = (ev: any) => Object.fromEntries(KEEP.filter((k) => ev[k] !== undefined).map((k) => [k, ev[k]]));
export const calendarRestore = (id: string, before: any) =>
    gfetch(`${CAL}/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recurrence: null, ...pick(before) }) });
export async function calendarRecreate(before: any) {
    const r = await gfetch(CAL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pick(before)) });
    return r.id as string;
}
export const calendarDelete = (id: string) => gfetch(`${CAL}/${encodeURIComponent(id)}`, { method: "DELETE" });

// ---------- Drive ----------
const DRIVE = "https://www.googleapis.com/drive/v3/files";
export async function driveSearch(text: string) {
    const safe = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const q = `(name contains '${safe}' or fullText contains '${safe}') and trashed = false`;
    const r = await gfetch(`${DRIVE}?${new URLSearchParams({ q, pageSize: "15", fields: "files(id,name,mimeType,modifiedTime,webViewLink)" })}`);
    return r.files || [];
}
export async function driveRecent() {
    const r = await gfetch(`${DRIVE}?${new URLSearchParams({ q: "trashed = false", orderBy: "modifiedTime desc", pageSize: "15", fields: "files(id,name,mimeType,modifiedTime,webViewLink)" })}`);
    return r.files || [];
}
export async function driveRead(id: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Bad file id.");
    const f = await gfetch(`${DRIVE}/${id}?fields=id,name,mimeType,webViewLink,size`);
    const exportAs: Record<string, string> = {
        "application/vnd.google-apps.document": "text/plain",
        "application/vnd.google-apps.spreadsheet": "text/csv",
        "application/vnd.google-apps.presentation": "text/plain"
    };
    let text: string;
    if (exportAs[f.mimeType]) text = await gfetch(`${DRIVE}/${id}/export?mimeType=${encodeURIComponent(exportAs[f.mimeType])}`, { raw: true });
    else if (/^text\/|json|xml|csv|markdown/.test(f.mimeType)) text = await gfetch(`${DRIVE}/${id}?alt=media`, { raw: true });
    else return { name: f.name, mimeType: f.mimeType, link: f.webViewLink, note: "Jarvis can read Google Docs, Sheets, Slides and text files; open this one with the link." };
    return { name: f.name, mimeType: f.mimeType, link: f.webViewLink, text: text.slice(0, 60000), truncated: text.length > 60000 };
}

/** Upload an HTML page as a new Google Doc. */
export async function driveCreateDoc(name: string, html: string) {
    const boundary = "jarvis" + crypto.randomBytes(8).toString("hex");
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, mimeType: "application/vnd.google-apps.document" })}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--${boundary}--`;
    const r = await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", {
        method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body
    });
    return { fileId: r.id as string, link: r.webViewLink as string };
}
/** Upload an .xlsx / .pptx and let Drive turn it into a Google Sheet / Slides deck. */
export async function driveCreateConverted(name: string, data: Buffer, mime: string, target: "spreadsheet" | "presentation") {
    const boundary = "jarvis" + crypto.randomBytes(8).toString("hex");
    const meta = JSON.stringify({ name, mimeType: `application/vnd.google-apps.${target}` });
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${boundary}--`)
    ]);
    const r = await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", {
        method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body
    });
    return { fileId: r.id as string, link: r.webViewLink as string };
}
export const driveTrash = (id: string) => gfetch(`${DRIVE}/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
