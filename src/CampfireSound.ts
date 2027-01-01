import { ensureNotifCtx, isNotifSoundEnabled } from "./Toast";

/** くり返す音の長さ。短いと、同じ音のくり返しに聞こえる */
const LOOP_SEC = 7;
const BUFFER_RATE = 22050;
/** くり返しのつなぎ目をなじませる長さ */
const BLEND_SEC = 0.3;
const CRACKLES_PER_SEC = 7;
/** そばにいるときの音量。宝箱の音やお知らせの音より小さくする */
const VOLUME = 0.3;
const FADE_SEC = 0.15;
const STOP_AFTER_SEC = 1;

/** 毎回同じ音になる乱数 (0 以上 1 未満) */
function createRandom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
}

/** 焚き火の音。低い「ゴー」という音に、不規則な「パチッ」を混ぜる。終わりは始めにつながる */
export function makeFireSamples(sampleRate: number): Float32Array<ArrayBuffer> {
    const random = createRandom(20270101);
    const noise = () => random() * 2 - 1;
    const length = LOOP_SEC * sampleRate;
    const blend = Math.round(BLEND_SEC * sampleRate);
    const smooth = 1 - Math.exp(-2 * Math.PI * 400 / sampleRate); // 400 Hz より高い音を弱める
    const roar = new Float32Array(length + blend);
    let low = 0;
    for (let i = 0; i < roar.length; i++) {
        low += (noise() - low) * smooth;
        roar[i] = low * 0.16;
    }
    const samples = roar.slice(0, length);
    for (let i = 0; i < blend; i++) {
        const ratio = i / blend;
        samples[i] = roar[i] * ratio + roar[length + i] * (1 - ratio);
    }
    for (let n = 0; n < LOOP_SEC * CRACKLES_PER_SEC; n++) {
        const start = Math.floor(random() * length);
        const loudness = 0.08 + 0.75 * random() ** 3; // ほとんどは小さく、たまに大きくはじける
        const decay = (0.001 + 0.005 * random()) * sampleRate;
        for (let i = 0; i < decay * 6; i++) samples[(start + i) % length] += noise() * loudness * Math.exp(-i / decay);
    }
    return samples.map((v) => Math.max(-1, Math.min(1, v)));
}

/** 焚き火の音を鳴らす。音声ファイルは使わず、その場で作る。「02d.通知音」がオフか、画面が隠れていれば鳴らさない */
export class CampfireSound {
    private buffer: AudioBuffer | null = null;
    private playing: { source: AudioBufferSourceNode; gain: GainNode; ctx: AudioContext } | null = null;
    private isResuming = false;

    constructor() {
        document.addEventListener("visibilitychange", () => { if (document.hidden) this.stop(); });
    }

    /** 音の大きさ (0〜1) を変える。0 なら止める。位置が変わるたびに何度呼んでもよい */
    setVolume(volume: number): void {
        if (volume <= 0 || document.hidden || !isNotifSoundEnabled()) {
            this.stop();
            return;
        }
        const ctx = this.readyContext();
        if (!ctx) return;
        this.playing ??= this.start(ctx);
        this.playing.gain.gain.setTargetAtTime(volume * VOLUME, ctx.currentTime, FADE_SEC);
    }

    /** 今すぐ鳴らせる AudioContext。まだなら null (次に呼ばれたときに、また試す) */
    private readyContext(): AudioContext | null {
        // 画面に触れる前に作ると、ブラウザが自動再生の警告を出す
        if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
        const ctx = ensureNotifCtx();
        if (!ctx) return null;
        if (ctx.state === "running") {
            this.isResuming = false;
            return ctx;
        }
        if (!this.isResuming) {
            this.isResuming = true;
            ctx.resume()
                .catch((e) => console.warn("CampfireSound resume:", e))
                .finally(() => { this.isResuming = false; });
        }
        return null;
    }

    private start(ctx: AudioContext): NonNullable<CampfireSound["playing"]> {
        this.buffer ??= this.createBuffer(ctx);
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(ctx.destination);
        const source = ctx.createBufferSource();
        source.buffer = this.buffer;
        source.loop = true;
        source.connect(gain);
        source.start();
        return { source, gain, ctx };
    }

    private createBuffer(ctx: AudioContext): AudioBuffer {
        const samples = makeFireSamples(BUFFER_RATE);
        const buffer = ctx.createBuffer(1, samples.length, BUFFER_RATE);
        buffer.copyToChannel(samples, 0);
        return buffer;
    }

    private stop(): void {
        if (!this.playing) return;
        const { source, gain, ctx } = this.playing;
        this.playing = null;
        gain.gain.setTargetAtTime(0, ctx.currentTime, FADE_SEC);
        source.stop(ctx.currentTime + STOP_AFTER_SEC);
    }
}
