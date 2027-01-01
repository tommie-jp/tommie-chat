/** 集計する期間 (ミリ秒)。これより短い間隔で読んでも、前の結果を返す */
const WINDOW_MS = 1000;

/** 1 秒あたりの回数と、かかった時間 */
export interface Rate {
    callsPerSec: number;
    msPerSec: number;
    /** 1 回にかかった時間の最大 (ミリ秒) */
    maxMs: number;
}

const NO_CALLS = { calls: 0, totalMs: 0, maxMs: 0 };

/** 処理の回数と時間を測り、実際に過ぎた時間で割って 1 秒あたりに直す */
export class RateMeter {
    private sum = NO_CALLS;
    private rate: Rate = { callsPerSec: 0, msPerSec: 0, maxMs: 0 };

    constructor(private startedAt: number = performance.now()) {}

    /** 1 回分の処理時間を足す */
    add(elapsedMs: number, now: number = performance.now()): void {
        const { calls, totalMs, maxMs } = this.sum;
        this.sum = { calls: calls + 1, totalMs: totalMs + elapsedMs, maxMs: Math.max(maxMs, elapsedMs) };
        this.roll(now);
    }

    /** 直近の期間の値。呼ばれなくなっていれば 0 になる */
    read(now: number = performance.now()): Rate {
        this.roll(now);
        return this.rate;
    }

    private roll(now: number): void {
        const elapsed = now - this.startedAt;
        if (elapsed < WINDOW_MS) return;
        const sec = elapsed / 1000;
        this.rate = { callsPerSec: this.sum.calls / sec, msPerSec: this.sum.totalMs / sec, maxMs: this.sum.maxMs };
        this.sum = NO_CALLS;
        this.startedAt = now;
    }
}
