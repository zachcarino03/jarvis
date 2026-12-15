// Double-clap detector. Pure logic (no browser APIs) so it can be tested with
// synthetic audio. Feed it consecutive blocks of mono samples (-1..1).
//
// A clap is a sudden, sharp sound: it jumps well above the room's background
// level and then FADES QUICKLY from its own peak (room echo is fine — it's much
// quieter than the clap itself). Talking and music stay near their peak for a
// long time, so they don't count. Two claps 120–900 ms apart trigger
// onDoubleClap. onSound(info) reports every sharp sound, for troubleshooting.

export function createClapDetector({ sampleRate, onDoubleClap, onSound, sensitivity = 1 }) {
    const MIN_PEAK = 0.12 / sensitivity;     // how loud a clap must be (0..1 of full scale)
    const ONSET_RATIO = 6 / sensitivity;     // how far above the background level
    const FADE = 0.3;                        // a clap has faded once it's below 30% of its peak…
    const MAX_FADE_MS = 170;                 // …and it must get there within this time
    const GIVE_UP_MS = 400;                  // still loud after this = talking / music
    const MIN_GAP_MS = 120, MAX_GAP_MS = 900;
    const COOLDOWN_MS = 2500;

    let noise = 0.01;       // running background level (block peak)
    let tMs = 0;
    let burstStart = null;
    let burstPeak = 0;
    let lastClapAt = -Infinity;
    let firedAt = -Infinity;
    let waitForQuiet = false; // after a long sound, ignore it until it actually stops

    function report(info) { if (onSound) onSound(info); }

    function clapHeard(at, peak, ms) {
        const gap = at - lastClapAt;
        if (gap >= MIN_GAP_MS && gap <= MAX_GAP_MS && at - firedAt > COOLDOWN_MS) {
            report({ peak, ms, clap: true, n: 2 });
            firedAt = at;
            lastClapAt = -Infinity;
            if (onDoubleClap) onDoubleClap();
        } else {
            report({ peak, ms, clap: true, n: 1 });
            lastClapAt = at;
        }
    }

    return function process(block) {
        let peak = 0;
        for (let i = 0; i < block.length; i++) {
            const v = Math.abs(block[i]);
            if (v > peak) peak = v;
        }
        const blockMs = (block.length / sampleRate) * 1000;

        if (waitForQuiet) {
            if (peak < MIN_PEAK * 0.5 || peak < noise * ONSET_RATIO * 0.5) waitForQuiet = false;
        } else if (burstStart === null) {
            if (peak >= MIN_PEAK && peak >= noise * ONSET_RATIO) {
                burstStart = tMs;
                burstPeak = peak;
            } else {
                if (peak >= MIN_PEAK * 0.5 && peak >= noise * ONSET_RATIO) report({ peak, ms: 0, clap: false, why: "too quiet" });
                noise = noise * 0.97 + Math.min(peak, 0.5) * 0.03; // learn the room while nothing sharp is happening
            }
        } else {
            burstPeak = Math.max(burstPeak, peak);
            const elapsed = tMs + blockMs - burstStart;
            if (peak < burstPeak * FADE) {
                const ms = Math.round(tMs - burstStart);
                if (ms <= MAX_FADE_MS) clapHeard(burstStart, burstPeak, ms);
                else { report({ peak: burstPeak, ms, clap: false, why: "too long" }); lastClapAt = -Infinity; }
                burstStart = null;
                burstPeak = 0;
            } else if (elapsed > GIVE_UP_MS) {
                report({ peak: burstPeak, ms: Math.round(elapsed), clap: false, why: "too long" });
                lastClapAt = -Infinity;
                burstStart = null;
                burstPeak = 0;
                waitForQuiet = true;
            }
        }
        tMs += blockMs;
        return peak;
    };
}
