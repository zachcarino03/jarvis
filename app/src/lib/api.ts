// Talking to the local Jarvis server.
export type JarvisEvent =
    | { type: "step"; id: string; text: string; state: "run" | "done" | "fail" | "wait" }
    | { type: "sources"; items: { title: string; url: string }[] }
    | { type: "approval"; id: string; summary: string }
    | { type: "gate"; id: string; title: string }
    | { type: "map"; title: string; embed: string; open: string }
    | { type: "link"; url: string; label: string }
    | { type: "document"; id: string; title: string }
    | { type: "reply"; text: string }
    | { type: "delta"; text: string }
    | { type: "delta_end" }
    | { type: "remembered"; fact: string }
    | { type: "stats"; model: string; tier: string; reason: string; firstWordMs: number | null; totalMs: number; toolCalls: number; tokensIn?: number; tokensCached?: number }
    | { type: "error"; message: string; detail?: string }
    | { type: "done"; [k: string]: unknown };

export async function getJson<T = any>(url: string): Promise<T> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
}

export async function postJson<T = any>(url: string, body: unknown = {}): Promise<T> {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
}

export async function deleteJson<T = any>(url: string): Promise<T> {
    const r = await fetch(url, { method: "DELETE" });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
}

// POST that streams back server-sent events (Live Operations).
export async function stream(url: string, body: unknown, onEvent: (e: JarvisEvent) => void, signal?: AbortSignal) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    if (!r.ok || !r.body) throw new Error(`Jarvis server error (${r.status}). Is it running?`);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i).replace(/^data: /, "");
            buf = buf.slice(i + 2);
            if (chunk.trim()) onEvent(JSON.parse(chunk));
        }
    }
}
