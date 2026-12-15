// Jarvis's voice: Kokoro, a small open-source text-to-speech model that runs on this
// Mac (free, no account). The model (~90 MB) downloads from Hugging Face the first time
// and is kept in data/models. If it can't load, the HUD falls back to the Mac's voice.
import path from "node:path";
import { config } from "./config.ts";

export const VOICES = [
    { id: "bm_george", label: "George (British)" },
    { id: "bm_lewis", label: "Lewis (British)" },
    { id: "bm_daniel", label: "Daniel (British)" },
    { id: "bm_fable", label: "Fable (British)" },
    { id: "am_michael", label: "Michael (American)" },
    { id: "am_fenrir", label: "Fenrir (American)" }
];
const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

type Engine = { generate: (text: string, opts: { voice: string }) => Promise<{ toWav: () => ArrayBuffer }> };
let state: "off" | "loading" | "ready" | "failed" = "off";
let lastError = "";
let engine: Promise<Engine> | null = null;
// Tests swap in a fake engine; nothing else should.
let factory: () => Promise<Engine> = async () => {
    const tf: any = await import("@huggingface/transformers");
    tf.env.cacheDir = path.join(config.dataDir, "models");
    const { KokoroTTS } = await import("kokoro-js");
    return (await KokoroTTS.from_pretrained(MODEL, { dtype: "q8", device: "cpu" })) as unknown as Engine;
};
export function _setEngineFactory(f: () => Promise<Engine>) { factory = f; engine = null; state = "off"; }

export const ttsEnabled = () => config.voiceEngine === "kokoro";
export function ttsStatus() { return { enabled: ttsEnabled(), state, error: lastError || null, voice: config.voice, voices: VOICES }; }

/** Start loading the model in the background (called at startup). */
export function warmUp(): Promise<Engine> {
    if (!engine) {
        state = "loading";
        engine = factory().then((e) => { state = "ready"; lastError = ""; return e; }, (err) => {
            state = "failed"; lastError = String(err?.message || err).slice(0, 300); engine = null; throw err;
        });
    }
    return engine;
}

/** Make text sound right when read aloud. */
export function speakable(text: string) {
    return text
        .replace(/https?:\/\/\S+/g, "the link")
        .replace(/[*_`#>|]+/g, "")
        .replace(/\s*\n+\s*/g, ". ")
        .replace(/\s{2,}/g, " ")
        .trim()
        .slice(0, 800);
}

let queue: Promise<unknown> = Promise.resolve();
/** One clip at a time (the model uses all the CPU it gets); returns WAV bytes. */
export function synthesize(text: string, voice?: string, signal?: AbortSignal): Promise<Buffer> {
    const v = VOICES.some((x) => x.id === voice) ? voice! : config.voice;
    const clean = speakable(text);
    if (!clean) return Promise.reject(new Error("Nothing to say."));
    const job = queue.then(async () => {
        if (signal?.aborted) throw new Error("cancelled"); // the HUD gave up on this one: don't spend the CPU
        const e = await warmUp();
        if (signal?.aborted) throw new Error("cancelled");
        const audio = await e.generate(clean, { voice: v });
        return Buffer.from(audio.toWav());
    });
    queue = job.catch(() => {});
    return job;
}
