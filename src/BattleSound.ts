import { ensureNotifCtx, isNotifSoundEnabled } from "./Toast";

/** 音の高さを from から to へ滑らせる */
interface Tone {
    type: OscillatorType;
    from: number;
    to: number;
    seconds: number;
    volume: number;
}

const TONES = {
    magic: { type: "sine", from: 500, to: 1400, seconds: 0.25, volume: 0.15 },
    hurt: { type: "square", from: 220, to: 90, seconds: 0.2, volume: 0.1 },
    died: { type: "triangle", from: 440, to: 60, seconds: 1.2, volume: 0.25 },
} satisfies Record<string, Tone>;

/** 指数で下げる音量は 0 にできないので、聞こえない大きさまで下げる */
const SILENT = 0.001;

/** 戦いの音を、音声ファイルなしで作って鳴らす。「02d.通知音」がオフなら鳴らさない */
export function playBattleSound(name: keyof typeof TONES): void {
    if (!isNotifSoundEnabled()) return;
    const ctx = ensureNotifCtx();
    if (!ctx) return;
    if (ctx.state !== "running") {
        ctx.resume().catch((e) => console.warn("playBattleSound resume:", e));
    }
    const { type, from, to, seconds, volume } = TONES[name];
    const start = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(SILENT, start + seconds);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + seconds);
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + seconds);
}
