import { ensureNotifCtx, isNotifSoundEnabled } from "./Toast";

/** ド・ミ・ソ・高いド (Hz) */
const NOTES = [523.25, 659.25, 783.99, 1046.5];
const NOTE_INTERVAL_SEC = 0.12;
const NOTE_LENGTH_SEC = 0.25;
const LAST_NOTE_LENGTH_SEC = 0.7;
const VOLUME = 0.2;
const QUIET_VOLUME = 0.06;
/** 指数で下げる音量は 0 にできないので、聞こえない大きさまで下げる */
const SILENT = 0.001;

/**
 * 宝を取ったときの音を鳴らす。音声ファイルは使わず、その場で作る。「02d.通知音」がオフなら鳴らさない。
 * isQuiet なら小さく鳴らす (ほかの人が取ったとき)
 */
export function playTreasureSound(isQuiet = false): void {
    if (!isNotifSoundEnabled()) return;
    const ctx = ensureNotifCtx();
    if (!ctx) return;
    if (ctx.state !== "running") {
        ctx.resume().catch((e) => console.warn("playTreasureSound resume:", e));
    }
    NOTES.forEach((frequency, i) => {
        const start = ctx.currentTime + i * NOTE_INTERVAL_SEC;
        const end = start + (i === NOTES.length - 1 ? LAST_NOTE_LENGTH_SEC : NOTE_LENGTH_SEC);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(isQuiet ? QUIET_VOLUME : VOLUME, start);
        gain.gain.exponentialRampToValueAtTime(SILENT, end);
        gain.connect(ctx.destination);
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = frequency;
        osc.connect(gain);
        osc.start(start);
        osc.stop(end);
    });
}
