// Jarvis's voice out, and the orb's push-to-talk in.
//
// Speech is a queue of sentences. Each sentence is turned into audio by the Kokoro
// voice on the Jarvis server (free, runs on this Mac) while the one before it plays,
// so Jarvis starts talking after the first sentence instead of the whole reply.
// If Kokoro isn't available, the Mac's own voice reads it instead.
const PREFERRED = ["Daniel", "Google UK English Male", "Arthur", "Oliver", "Jamie"];

function pickVoice(): SpeechSynthesisVoice | null {
    const vs = window.speechSynthesis?.getVoices() || [];
    const saved = localStorage.getItem("zj_voice");
    if (saved) { const v = vs.find((x) => x.name === saved); if (v) return v; }
    for (const n of PREFERRED) { const v = vs.find((x) => x.name.includes(n)); if (v) return v; }
    return vs.find((v) => v.lang === "en-GB") || vs.find((v) => /^en/i.test(v.lang)) || null;
}

// ---------- settings ----------
export const engine = () => (localStorage.getItem("zj_engine") === "mac" ? "mac" : "kokoro");
export const kokoroVoice = () => localStorage.getItem("zj_kvoice") || "";
let kokoroDownUntil = 0; // after a failure, use the Mac voice for a minute before trying again

// ---------- unlocking (Safari and the Dock app only allow sound after a click or key) ----------
let ctx: AudioContext | null = null;
let unlocked = false;
let onBlocked: ((isBlocked: boolean) => void) | null = null;
let unblockWaiters: (() => void)[] = [];
export function onSpeechBlocked(cb: (isBlocked: boolean) => void) { onBlocked = cb; }

function audioCtx() {
    if (!ctx) ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    return ctx;
}

export function unlockSpeech() {
    try { audioCtx().resume(); } catch { /* ignore */ }
    if (!unlocked && window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        window.speechSynthesis.speak(u);
    }
    unlocked = true;
    if (unblockWaiters.length) {
        const w = unblockWaiters; unblockWaiters = [];
        onBlocked?.(false);
        w.forEach((f) => f());
    }
}

function waitForUnlock(): Promise<void> {
    onBlocked?.(true);
    return new Promise((r) => unblockWaiters.push(r));
}

// ---------- the queue ----------
type Item = { text: string; audio: Promise<AudioBuffer | null> | null };
let gen = 0;               // bumps on stop, so old playback gives up
let current: AudioBufferSourceNode | null = null;

// Requests for audio that are still waiting. Stopping (or a new reply) cancels them, so the old
// reply's sentences don't hold up the new one on the server.
const pending = new Set<AbortController>();
let slowListener: ((msg: string) => void) | null = null;
export function onVoiceSlow(f: (msg: string) => void) { slowListener = f; }

export function stopSpeaking() {
    gen++;
    for (const c of pending) c.abort();
    pending.clear();
    try { current?.stop(); } catch { /* ignore */ }
    current = null;
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}

/**
 * The AI voice for one sentence. The first sentence gets 7 seconds: if the voice is that slow
 * (a busy or low-battery Mac), the whole reply is spoken with the Mac voice instead of making
 * you wait, and the AI voice is left alone for 2 minutes so it can catch up.
 */
async function fetchAudio(text: string, timeoutMs = 30_000, isFirst = false): Promise<AudioBuffer | null> {
    if (engine() === "mac" || Date.now() < kokoroDownUntil) return null;
    const c = new AbortController(); pending.add(c);
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        if (isFirst) { kokoroDownUntil = Date.now() + 120_000; for (const p of pending) p.abort(); pending.clear(); slowListener?.(`THE AI VOICE TOOK OVER ${Math.round(timeoutMs / 1000)} SECONDS, SO THE MAC VOICE IS SPEAKING FOR NOW`); }
        else c.abort();
    }, timeoutMs);
    try {
        const r = await fetch("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, voice: kokoroVoice() || undefined }), signal: c.signal });
        if (!r.ok) { kokoroDownUntil = Date.now() + 60_000; return null; }
        return await audioCtx().decodeAudioData(await r.arrayBuffer());
    } catch {
        if (!timedOut && !c.signal.aborted) kokoroDownUntil = Date.now() + 60_000; // a real failure, not a cancel
        return null;
    } finally { clearTimeout(timer); pending.delete(c); }
}

async function playBuffer(buf: AudioBuffer, my: number) {
    const c = audioCtx();
    if (c.state === "suspended") {
        try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 400))]); } catch { /* ignore */ }
        if (c.state === "suspended") await waitForUnlock();
    }
    if (my !== gen) return;
    await new Promise<void>((resolve) => {
        const src = c.createBufferSource();
        src.buffer = buf;
        src.connect(c.destination);
        src.onended = () => { if (current === src) current = null; resolve(); };
        current = src;
        src.start();
    });
}

function speakWithMac(text: string, my: number): Promise<void> {
    const synth = window.speechSynthesis;
    if (!synth) return new Promise((r) => setTimeout(r, Math.max(800, text.length * 50)));
    return new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        const v = pickVoice();
        if (v) u.voice = v;
        u.lang = v?.lang || "en-GB";
        u.rate = Number(localStorage.getItem("zj_rate")) || 1;
        u.pitch = 0.9;
        let done = false, started = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        u.onstart = () => { started = true; unlocked = true; };
        u.onend = finish;
        u.onerror = async (e: any) => {
            if (done) return;
            if (e?.error === "not-allowed" && !unlocked) { done = true; await waitForUnlock(); if (my === gen) { await speakWithMac(text, my); } resolve(); return; }
            finish();
        };
        // No sound started: the browser is blocking speech until a click.
        setTimeout(async () => {
            if (!done && !started && !synth.speaking && !unlocked) {
                done = true; synth.cancel();
                await waitForUnlock();
                if (my === gen) await speakWithMac(text, my);
                resolve();
            }
        }, 2500);
        synth.speak(u);
    });
}

export interface SpeechStream {
    push(sentence: string): void;   // add a sentence to say
    finish(): void;                 // no more sentences; onEnd fires once the queue is spoken
}

/** Start speaking a reply that arrives bit by bit. */
export function startSpeech(onLine: (s: string) => void, onEnd: () => void, onFirstSound?: (engine: "kokoro" | "mac") => void): SpeechStream {
    stopSpeaking();
    const my = gen;
    const items: Item[] = [];
    let finished = false, running = false, ended = false;
    const end = () => { if (!ended && my === gen) { ended = true; onEnd(); } };
    let first = true, firstRequested = false;
    const sounding = (e: "kokoro" | "mac") => { if (first) { first = false; onFirstSound?.(e); } };
    const run = async () => {
        if (running) return;
        running = true;
        while (my === gen && items.length) {
            const it = items.shift()!;
            onLine(it.text);
            const buf = it.audio ? await it.audio : null;
            if (my !== gen) break;
            if (buf) { sounding("kokoro"); await playBuffer(buf, my); }
            else { sounding("mac"); await speakWithMac(it.text, my); }
        }
        running = false;
        if (finished && !items.length) end();
    };
    return {
        push(sentence: string) {
            const s = sentence.trim();
            if (!s || my !== gen) return;
            // Ask for this sentence's audio right away, so it's ready when its turn comes.
            const isFirst = !firstRequested; firstRequested = true;
            items.push({ text: s, audio: engine() === "kokoro" ? fetchAudio(s, isFirst ? 7_000 : 45_000, isFirst) : null });
            run();
        },
        finish() { finished = true; if (!running && !items.length) end(); }
    };
}

/** Split text into sentences (keeps the punctuation). */
export function sentences(text: string): string[] {
    return text.replace(/([.!?])\s+/g, "$1|").split("|").map((s) => s.trim()).filter(Boolean);
}

/** Speak a whole reply; onLine shows each sentence; onEnd when finished (not when stopped). */
export function speak(text: string, onLine: (s: string) => void, onEnd: () => void) {
    const s = startSpeech(onLine, onEnd);
    sentences(text).forEach((x) => s.push(x));
    s.finish();
}

/**
 * Listen for one thing Zach says. If he doesn't start talking within `silenceMs`, the mic turns
 * off by itself; once he's talking it stops when he pauses (and after 30 s at most).
 */
export function listenOnce(onText: (t: string) => void, onState: (listening: boolean) => void, opts: { silenceMs?: number; onEnd?: (heard: boolean) => void } = {}): (() => void) | null {
    const SR: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return null;
    const rec = new SR();
    rec.lang = "en-US"; rec.interimResults = false; rec.continuous = false;
    let text = "", spoke = false, ended = false;
    const stop = () => { try { rec.stop(); } catch { /* ignore */ } };
    const silence = setTimeout(() => { if (!spoke) stop(); }, opts.silenceMs ?? 8000);
    const cap = setTimeout(stop, 30_000);
    rec.onstart = () => onState(true);
    rec.onspeechstart = () => { spoke = true; };
    rec.onresult = (e: any) => { spoke = true; for (let i = e.resultIndex; i < e.results.length; i++) text += e.results[i][0].transcript; };
    rec.onend = () => {
        if (ended) return;
        ended = true;
        clearTimeout(silence); clearTimeout(cap);
        onState(false);
        if (text.trim()) onText(text.trim());
        opts.onEnd?.(!!text.trim());
    };
    rec.onerror = () => {};
    try { rec.start(); } catch { rec.onend(); return null; }
    return stop;
}
