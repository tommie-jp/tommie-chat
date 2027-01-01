import { describe, expect, test } from "vitest";
import { RateMeter } from "../src/RateMeter";

describe("RateMeter (1 秒あたりの回数と時間)", () => {
    test("1 秒に 3 回なら 3 回/秒", () => {
        const meter = new RateMeter(0);
        meter.add(1, 100);
        meter.add(2, 200);
        meter.add(3, 1000);
        expect(meter.read(1000)).toEqual({ callsPerSec: 3, msPerSec: 6, maxMs: 3 });
    });

    test("10 秒に 1 回なら 0.1 回/秒 (1 回/秒にしない)", () => {
        const meter = new RateMeter(0);
        meter.add(5, 10_000);
        expect(meter.read(10_000)).toEqual({ callsPerSec: 0.1, msPerSec: 0.5, maxMs: 5 });
    });

    test("呼ばれなくなったら 0 に戻る", () => {
        const meter = new RateMeter(0);
        meter.add(5, 1000);
        expect(meter.read(1500).callsPerSec).toBe(1);
        expect(meter.read(2000)).toEqual({ callsPerSec: 0, msPerSec: 0, maxMs: 0 });
    });
});
