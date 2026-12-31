import { beforeEach, describe, expect, test, vi } from "vitest";

const toast = vi.hoisted(() => ({ isNotifSoundEnabled: vi.fn(), ensureNotifCtx: vi.fn() }));
vi.mock("../src/Toast", () => toast);
import { playTreasureSound } from "../src/TreasureSound";

function fakeContext(state: string) {
    const oscillators: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
    const ctx = {
        state,
        currentTime: 10,
        destination: {},
        resume: vi.fn(async () => {}),
        createOscillator: vi.fn(() => {
            const osc = { type: "", frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
            oscillators.push(osc);
            return osc;
        }),
        createGain: vi.fn(() => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() })),
    };
    return { ctx, oscillators };
}

describe("playTreasureSound", () => {
    beforeEach(() => { toast.isNotifSoundEnabled.mockReturnValue(true); });

    test("音を順に鳴らし、すべて止める", () => {
        const { ctx, oscillators } = fakeContext("running");
        toast.ensureNotifCtx.mockReturnValue(ctx);
        playTreasureSound();
        const starts = oscillators.map(o => o.start.mock.calls[0][0] as number);
        expect(starts.length).toBeGreaterThan(1);
        expect(starts[0]).toBeGreaterThanOrEqual(10);
        expect(starts).toEqual([...starts].sort((a, b) => a - b));
        for (const o of oscillators) expect(o.stop).toHaveBeenCalledTimes(1);
    });

    test("音が止められた状態なら再開してから鳴らす", () => {
        const { ctx, oscillators } = fakeContext("suspended");
        toast.ensureNotifCtx.mockReturnValue(ctx);
        playTreasureSound();
        expect(ctx.resume).toHaveBeenCalledTimes(1);
        expect(oscillators.length).toBeGreaterThan(0);
    });

    test("通知音をオフにしていれば鳴らさない", () => {
        const { ctx } = fakeContext("running");
        toast.ensureNotifCtx.mockReturnValue(ctx);
        toast.isNotifSoundEnabled.mockReturnValue(false);
        playTreasureSound();
        expect(ctx.createOscillator).not.toHaveBeenCalled();
    });

    test("音を使えないブラウザでもエラーにしない", () => {
        toast.ensureNotifCtx.mockReturnValue(null);
        expect(() => playTreasureSound()).not.toThrow();
    });
});
