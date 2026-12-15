// "Hey Jarvis" (speech) and a double clap (microphone) wake Jarvis and bring
// the Dock app forward through the local server.
// Plain JS module shared with the Athlete Factory Jarvis.
import { createClapDetector } from "./clap.js";

const WAKE_WORD = /\b(?:hey|hi|ok|okay|yo)[\s,]+(?:jarvis|jarvas|jervis|jarvi)\b[\s,.!?]*(.*)$/i;

export interface WakeHandle { stop: () => void; pause: () => void; resume: () => void }

export async function startWake(onWake: (source: string, command: string) => void, onInfo: (msg: string) => void, isSpeaking: () => boolean): Promise<WakeHandle> {
    let on = true, paused = false;
    let rec: any = null;
    let lastAt = 0;
    const fire = (source: string, command: string) => {
        if (Date.now() - lastAt < 3000 || isSpeaking()) return;
        lastAt = Date.now();
        fetch("/api/wake", { method: "POST", headers: { "Content-Type": "application/json", "X-Jarvis": "wake" }, body: "{}" })
            .then((r) => r.json()).then((r) => { if (!r.ok && r.reason) onInfo(`WAKE: ${r.reason}`); }).catch(() => {});
        onWake(source, command);
    };

    // Wake word (browser speech recognition, restarted whenever it stops).
    const SR: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const startWord = () => {
        if (!on || paused || !SR) return;
        rec = new SR();
        rec.lang = "en-US"; rec.continuous = true; rec.interimResults = false;
        rec.onresult = (e: any) => {
            for (let i = e.resultIndex; i < e.results.length; i++) {
                if (!e.results[i].isFinal) continue;
                const m = WAKE_WORD.exec(e.results[i][0].transcript.trim());
                if (m) fire("HEY JARVIS", (m[1] || "").trim());
            }
        };
        rec.onerror = (e: any) => { if (e.error === "not-allowed") { onInfo("Microphone blocked for 'Hey Jarvis'"); on = false; } };
        rec.onend = () => { rec = null; if (on && !paused) setTimeout(startWord, 400); };
        try { rec.start(); } catch { /* already running */ }
    };
    if (SR) startWord(); else onInfo("This browser can't listen for 'Hey Jarvis' — claps still work");

    // Double clap (AudioWorklet keeps working when the window is in the background).
    let audio: { ctx: AudioContext; stream: MediaStream } | null = null;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        const ctx = new AudioContext();
        await ctx.audioWorklet.addModule("/clap-worklet.js");
        const tap = new AudioWorkletNode(ctx, "clap-tap");
        const detect = createClapDetector({ sampleRate: ctx.sampleRate, onDoubleClap: () => fire("DOUBLE CLAP", ""), onSound: undefined });
        tap.port.onmessage = (e) => detect(e.data);
        ctx.createMediaStreamSource(stream).connect(tap);
        audio = { ctx, stream };
        if (ctx.state === "suspended") onInfo("Click anywhere once to arm clap detection");
        document.addEventListener("pointerdown", () => ctx.state === "suspended" && ctx.resume(), { once: true });
    } catch (err: any) {
        onInfo(`Clap detection unavailable: ${err.message}`);
    }

    return {
        // The browser allows one speech listener at a time: pause the wake word while the mic is open.
        pause() { paused = true; try { rec?.abort(); } catch { /* ignore */ } },
        resume() { if (!paused) return; paused = false; if (!rec) setTimeout(startWord, 300); },
        stop() {
            on = false;
            try { rec?.abort(); } catch { /* ignore */ }
            audio?.stream.getTracks().forEach((t) => t.stop());
            audio?.ctx.close().catch(() => {});
        }
    };
}
