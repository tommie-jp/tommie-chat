import { describe, expect, test } from "vitest";
import { EMPTY_HOLD_MS, LINGER_MS, aimAt, fullState, isWorn, stepBar, type BarState } from "../src/VitalsBarLevels";

/** 0.1 秒ずつ進める */
function run(state: BarState, from: number, ms: number): BarState {
    let next = state;
    for (let at = from; at < from + ms; at += 100) next = stepBar(next, 0.1, at);
    return next;
}

describe("VitalsBarLevels", () => {
    test("満タンの間は何もせず、出さない", () => {
        const full = fullState(true);
        expect(stepBar(full, 0.1, 1000)).toBe(full);
        expect(isWorn(full, 1000)).toBe(false);
    });

    test("届いた値まで、なめらかに動く", () => {
        const aimed = aimAt(fullState(true), { hp: 0.5, mp: 0.9 });
        expect(isWorn(aimed, 0)).toBe(true);
        const mid = stepBar(aimed, 0.1, 0);
        expect(mid.shown.hp).toBeGreaterThan(0.5);
        expect(mid.shown.hp).toBeLessThan(1);
        expect(run(aimed, 0, 2000).shown).toEqual({ hp: 0.5, mp: 0.9 });
    });

    test("満タンに戻ったら、少し後に消す", () => {
        const back = run(aimAt(run(aimAt(fullState(true), { hp: 0.9, mp: 1 }), 0, 1000), { hp: 1, mp: 1 }), 1000, 1000);
        expect(back.shown).toEqual({ hp: 1, mp: 1 });
        expect(isWorn(back, 2000)).toBe(true);
        expect(isWorn(back, 2000 + LINGER_MS)).toBe(false);
    });

    test("倒れたら、空になって少し止まってから、満タンに戻る。すぐ後に満タンの値が届いても同じ", () => {
        const low = run(aimAt(fullState(true), { hp: 0.1, mp: 0.5 }), 0, 2000);
        const dying = aimAt(aimAt(low, { hp: 0, mp: 1 }), { hp: 1, mp: 1 });
        const empty = run(dying, 2000, 200);
        expect(empty.shown.hp).toBe(0);
        expect(stepBar(empty, 0.1, empty.holdUntil - 1).shown.hp).toBe(0);
        expect(empty.holdUntil).toBeLessThanOrEqual(2200 + EMPTY_HOLD_MS);
        expect(run(empty, empty.holdUntil, 2000).shown).toEqual({ hp: 1, mp: 1 });
    });

    test("MP のない相手には、MP を作らない", () => {
        expect(run(aimAt(fullState(false), { hp: 0.5, mp: null }), 0, 2000).shown).toEqual({ hp: 0.5, mp: null });
    });
});
