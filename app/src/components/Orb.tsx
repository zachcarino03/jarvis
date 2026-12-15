// The particle orb from the mission-control design. Pulses with Jarvis's mode.
import { useEffect, useRef } from "react";

export type Mode = "IDLE" | "LISTENING" | "PROCESSING" | "SPEAKING";

export default function Orb({ mode, onClick }: { mode: Mode; onClick: () => void }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const modeRef = useRef(mode);
    modeRef.current = mode;

    useEffect(() => {
        const c = canvas.current!;
        const N = 680, GA = Math.PI * (3 - Math.sqrt(5));
        const ps = Array.from({ length: N }, (_, i) => {
            const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), th = GA * i;
            return { x: Math.cos(th) * r, y, z: Math.sin(th) * r, ph: Math.random() * 6.283, sz: 0.7 + Math.random() * 0.6 };
        });
        const sprite = document.createElement("canvas");
        sprite.width = sprite.height = 48;
        const g = sprite.getContext("2d")!, gr = g.createRadialGradient(24, 24, 0, 24, 24, 24);
        gr.addColorStop(0, "rgba(230,252,255,1)"); gr.addColorStop(0.25, "rgba(90,232,255,.85)"); gr.addColorStop(0.6, "rgba(30,150,255,.25)"); gr.addColorStop(1, "rgba(30,150,255,0)");
        g.fillStyle = gr; g.fillRect(0, 0, 48, 48);

        let raf = 0, E = 0.1, last = performance.now(), lastDraw = 0;
        const t0 = last;
        const frame = (now: number) => {
            raf = requestAnimationFrame(frame);
            // Don't burn the Mac drawing 680 glowing dots at 60 fps when nobody is looking:
            // full speed while it's talking or listening, 30 fps when idle, about 10 fps when
            // you're in another app, and nearly stopped when the window is hidden.
            const gap = document.hidden ? 1000 : !document.hasFocus() ? 100 : modeRef.current === "IDLE" ? 33 : 16;
            if (now - lastDraw < gap) return;
            lastDraw = now;
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            const W = c.clientWidth, H = c.clientHeight;
            if (!W || !H) return;
            // Keep the drawing buffer the same shape as the element, or the orb gets stretched.
            const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
            if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
            const ctx = c.getContext("2d")!;
            const t = (now - t0) / 1000, dt = Math.min(0.05, (now - last) / 1000); last = now;
            const m = modeRef.current, TAU = Math.PI * 2;
            E += (({ IDLE: 0.1, LISTENING: 0.5, PROCESSING: 0.7, SPEAKING: 0.85 } as const)[m] - E) * Math.min(1, dt * 4);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
            const cx = W / 2, cy = H / 2, M = Math.max(40, Math.min(W, H) / 2 - 3);
            const pulse = m === "SPEAKING" ? (0.5 + 0.5 * Math.sin(t * 9)) * (0.65 + 0.35 * Math.sin(t * 3.3 + 1)) : m === "PROCESSING" ? 0.5 + 0.5 * Math.sin(t * 5) : m === "LISTENING" ? 0.5 + 0.5 * Math.sin(t * 3.2) : 0.5 + 0.5 * Math.sin(t * 1.2);
            const act = m === "IDLE" ? 0 : 1, glow = 0.35 + 0.65 * E + 0.25 * pulse * act;
            const col = (a: number) => `rgba(55,227,255,${a})`, blue = (a: number) => `rgba(26,155,255,${a})`;
            ctx.save(); ctx.shadowColor = col(0.9); ctx.shadowBlur = 6 + 10 * E;
            const rA = M * 0.97, rB = M * 0.8, rC = M * 0.68;
            ctx.lineWidth = 1; ctx.strokeStyle = col(0.45); ctx.beginPath(); ctx.arc(cx, cy, rA, 0, TAU); ctx.stroke();
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.04); ctx.beginPath();
            for (let i = 0; i < 144; i++) { const a = (i / 144) * TAU, l = i % 12 === 0 ? 10 : i % 4 === 0 ? 6 : 3; ctx.moveTo(Math.cos(a) * rA, Math.sin(a) * rA); ctx.lineTo(Math.cos(a) * (rA - l), Math.sin(a) * (rA - l)); }
            ctx.strokeStyle = col(0.55); ctx.stroke(); ctx.restore();
            if (M > 110) {
                ctx.shadowBlur = 0; ctx.fillStyle = col(0.7); ctx.font = '9px "Share Tech Mono",monospace'; ctx.textAlign = "center"; ctx.textBaseline = "middle";
                for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU + t * 0.04 - Math.PI / 2; ctx.fillText(String(i * 30).padStart(3, "0"), cx + Math.cos(a) * (rA - 19), cy + Math.sin(a) * (rA - 19)); }
                ctx.shadowBlur = 6 + 10 * E;
            }
            ([[0, 0.9, 3, 0.9, 0.22], [2.2, 0.5, 3, 0.8, -0.31], [4.1, 0.28, 3, 0.7, 0.4]] as const).forEach((a) => { ctx.beginPath(); ctx.arc(cx, cy, rA, a[0] + t * a[4], a[0] + a[1] + t * a[4]); ctx.lineWidth = a[2]; ctx.strokeStyle = col(a[3]); ctx.stroke(); });
            ctx.lineWidth = 1; ctx.strokeStyle = col(0.4); ctx.beginPath(); ctx.arc(cx, cy, rB, 0, TAU); ctx.stroke();
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(-t * 0.07); ctx.beginPath();
            for (let i = 0; i < 90; i++) { const a = (i / 90) * TAU, l = i % 5 === 0 ? 8 : 4; ctx.moveTo(Math.cos(a) * rB, Math.sin(a) * rB); ctx.lineTo(Math.cos(a) * (rB - l), Math.sin(a) * (rB - l)); }
            ctx.strokeStyle = col(0.5); ctx.stroke(); ctx.restore();
            ([[0.6, 1.3, 4, 0.85, -0.5], [3.4, 0.7, 4, 0.7, 0.35], [5.4, 0.4, 2, 0.9, -0.8]] as const).forEach((a) => { ctx.beginPath(); ctx.arc(cx, cy, rB - 12, a[0] + t * a[4], a[0] + a[1] + t * a[4]); ctx.lineWidth = a[2]; ctx.strokeStyle = blue(a[3]); ctx.stroke(); });
            ctx.setLineDash([2, 6]); ctx.strokeStyle = col(0.3); ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, rC, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
            ctx.restore();
            ctx.save(); ctx.globalCompositeOperation = "lighter";
            const R = M * 0.56 * (1 + 0.035 * pulse * (0.3 + E));
            const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * (1.15 + 0.35 * E));
            cg.addColorStop(0, `rgba(60,200,255,${0.1 + 0.3 * glow})`); cg.addColorStop(0.6, `rgba(26,155,255,${0.05 + 0.12 * glow})`); cg.addColorStop(1, "rgba(26,155,255,0)");
            ctx.fillStyle = cg; ctx.fillRect(cx - R * 2, cy - R * 2, R * 4, R * 4);
            const ay = t * (0.16 + 0.55 * E), ca = Math.cos(ay), sa = Math.sin(ay), cxr = Math.cos(0.38), sxr = Math.sin(0.38), bright = 0.55 + 0.45 * glow;
            for (const p of ps) {
                const x1 = p.x * ca + p.z * sa, z1 = -p.x * sa + p.z * ca, y2 = p.y * cxr - z1 * sxr, z2 = p.y * sxr + z1 * cxr;
                const disp = 1 + E * 0.07 * Math.sin(t * 5 + p.ph) * act + 0.01 * Math.sin(t * 1.4 + p.ph);
                const sc = 1 / (1 - 0.22 * z2), depth = (z2 + 1) / 2, s = (2.2 + 4.2 * depth) * p.sz * (1 + 0.25 * E);
                ctx.globalAlpha = Math.min(1, (0.12 + 0.88 * Math.pow(depth, 1.7)) * bright);
                ctx.drawImage(sprite, cx + x1 * R * sc * disp - s, cy + y2 * R * sc * disp - s, s * 2, s * 2);
            }
            ctx.restore();
        };
        raf = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(raf);
    }, []);

    return (
        <button type="button" className="orb on" onClick={onClick} aria-label="Talk to Jarvis (click to speak)">
            <canvas ref={canvas} aria-hidden="true" />
        </button>
    );
}
