import { beforeEach, describe, expect, test, vi } from "vitest";

const toast = vi.hoisted(() => ({ isNotifSoundEnabled: vi.fn(), ensureNotifCtx: vi.fn() }));
vi.mock("../src/Toast", () => toast);
import { CampfireSound, makeFireSamples } from "../src/CampfireSound";

function fakeContext(state: string) {
    const sources: { loop: boolean; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
    const setTargetAtTime = vi.fn();
    const ctx = {
        state, currentTime: 10, sampleRate: 8000, destination: {},
        resume: vi.fn(async () => {}),
        createBuffer: vi.fn(() => ({ copyToChannel: vi.fn() })),
        createBufferSource: vi.fn(() => {
            const source = { buffer: null, loop: false, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
            sources.push(source);
            return source;
        }),
        createGain: vi.fn(() => ({ gain: { value: 1, setTargetAtTime }, connect: vi.fn() })),
    };
    return { ctx, sources, volume: () => setTargetAtTime.mock.lastCall![0] as number };
}

describe("makeFireSamples", () => {
    const samples = makeFireSamples(8000);

    test("音割れせず、低い燃える音の上に、はじける音が混じる", () => {
        const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
        const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
        expect(peak).toBeLessThanOrEqual(1);
        expect(peak / rms).toBeGreaterThan(6); // ずっと同じ大きさの雑音ではない
        expect(rms).toBeGreaterThan(0.01);
    });

    test("くり返しのつなぎ目で、プツッと鳴らない", () => {
        const jumps = Array.from({ length: 2000 }, (_, i) => Math.abs(samples[i + 1] - samples[i])).sort((a, b) => a - b);
        expect(Math.abs(samples[0] - samples[samples.length - 1])).toBeLessThanOrEqual(jumps[1990]);
    });
});

describe("CampfireSound", () => {
    let hide: () => void;
    const page = { hidden: false, addEventListener: (_: string, f: () => void) => { hide = () => { page.hidden = true; f(); }; } };
    beforeEach(() => {
        page.hidden = false;
        vi.stubGlobal("document", page);
        vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
        toast.isNotifSoundEnabled.mockReturnValue(true);
        toast.ensureNotifCtx.mockReset();
    });

    const setup = (state = "running") => {
        const fake = fakeContext(state);
        toast.ensureNotifCtx.mockReturnValue(fake.ctx);
        return { ...fake, sound: new CampfireSound() };
    };

    test("近づくとくり返し鳴らし、大きさだけを変え、離れると止める", () => {
        const { sound, sources, volume } = setup();
        sound.setVolume(0.2);
        const quiet = volume();
        sound.setVolume(1);
        expect(sources).toHaveLength(1);
        expect(sources[0].loop).toBe(true);
        expect(volume()).toBeGreaterThan(quiet);
        sound.setVolume(0);
        expect(volume()).toBe(0);
        expect(sources[0].stop).toHaveBeenCalledTimes(1);
        sound.setVolume(0);
        expect(sources[0].stop).toHaveBeenCalledTimes(1);
        sound.setVolume(1);
        expect(sources).toHaveLength(2);
    });

    test("通知音をオフにすると止まり、鳴らさない", () => {
        const { sound, sources } = setup();
        sound.setVolume(1);
        toast.isNotifSoundEnabled.mockReturnValue(false);
        sound.setVolume(1);
        expect(sources[0].stop).toHaveBeenCalledTimes(1);
        sound.setVolume(1);
        expect(sources).toHaveLength(1);
    });

    test("画面を隠したら止める", () => {
        const { sound, sources } = setup();
        sound.setVolume(1);
        hide();
        expect(sources[0].stop).toHaveBeenCalledTimes(1);
        sound.setVolume(1);
        expect(sources).toHaveLength(1);
    });

    test("まだ画面に触れていないうちは、音の準備もしない", () => {
        vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
        const { sound } = setup();
        sound.setVolume(1);
        expect(toast.ensureNotifCtx).not.toHaveBeenCalled();
    });

    test("音が止められた状態なら再開を 1 度だけ頼み、再開したら鳴らす", () => {
        const { sound, ctx, sources } = setup("suspended");
        ctx.resume.mockReturnValue(new Promise(() => {}));
        sound.setVolume(1);
        sound.setVolume(1);
        expect(ctx.resume).toHaveBeenCalledTimes(1);
        expect(sources).toHaveLength(0);
        ctx.state = "running";
        sound.setVolume(1);
        expect(sources).toHaveLength(1);
    });
});
