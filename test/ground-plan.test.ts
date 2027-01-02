import { describe, expect, test } from "vitest";
import { groundPlanRefusal, parseGroundPlan, parseGroundPlanAck, planForward } from "../src/GroundPlan";

describe("parseGroundPlan", () => {
    test("サーバーの案を読む", () => {
        expect(parseGroundPlan({ id: 1798870768373, cells: [[0, 0, 1], [0, -1, 2], [3, 4, 0]], message: "道です" })).toEqual({
            id: 1798870768373, cells: [[0, 0, 1], [0, -1, 2], [3, 4, 0]], message: "道です", error: null, clipped: false,
        });
        expect(parseGroundPlan({ id: 2, cells: [], message: "", clipped: true })?.clipped).toBe(true);
    });

    test("形の違う案は使わない", () => {
        const bad: unknown[] = [
            null, "x", {}, { id: "1", cells: [] }, { id: 1 }, { id: 1.5, cells: [] },
            { id: 1, cells: [[0, 0]] }, { id: 1, cells: [[0, 0, 3]] }, { id: 1, cells: [[0, 0, -1]] },
            { id: 1, cells: [[0.5, 0, 1]] }, { id: 1, cells: [["0", 0, 1]] }, { id: 1, cells: [[0, 0, 1, 0]] },
            { id: 1, cells: Array.from({ length: 129 }, (_, i) => [i, 0, 1]) },
        ];
        for (const data of bad) expect(parseGroundPlan(data), JSON.stringify(data)).toBeNull();
        expect(parseGroundPlan({ id: 1, cells: Array.from({ length: 128 }, (_, i) => [i, 0, 1]) })?.cells).toHaveLength(128);
    });

    test("案を作れなかった理由を読む。知らない理由は失敗にし、タイルは使わない", () => {
        expect(parseGroundPlan({ id: 1, cells: [], message: "", error: "toolarge" })?.error).toBe("toolarge");
        const unknown = parseGroundPlan({ id: 1, cells: [[0, 0, 1]], message: "", error: "something-new" });
        expect(unknown?.error).toBe("failed");
        expect(unknown?.cells).toEqual([]);
        expect(parseGroundPlan({ id: 1, cells: [], error: "" })?.error).toBeNull();
        for (const error of [true, 1, {}]) { // 文字でない値も、失敗として扱う
            expect(parseGroundPlan({ id: 1, cells: [[0, 0, 1]], error }), JSON.stringify(error)).toMatchObject({ error: "failed", cells: [] });
        }
    });

    test("一言は、文字でなければ空にし、長すぎれば 200 文字に切る", () => {
        expect(parseGroundPlan({ id: 1, cells: [], message: 5 })?.message).toBe("");
        expect([...parseGroundPlan({ id: 1, cells: [], message: "😀".repeat(300) })!.message]).toHaveLength(200);
    });
});

describe("parseGroundPlanAck", () => {
    test("番号と残りの回数を読む", () => {
        expect(parseGroundPlanAck({ id: 5, left: 29 })).toEqual({ ok: true, id: 5, left: 29 });
        expect(parseGroundPlanAck({ id: 5, left: -1 })).toEqual({ ok: true, id: 5, left: null });
        expect(parseGroundPlanAck({ id: 5 })).toEqual({ ok: true, id: 5, left: null });
    });

    test("番号が読めなければ、失敗として扱う", () => {
        for (const data of [null, {}, { id: "5" }, { id: 1.5 }]) expect(parseGroundPlanAck(data)).toEqual({ ok: false, reason: "failed" });
    });
});

describe("groundPlanRefusal", () => {
    test("サーバーの文から、断った理由を決める", () => {
        const cases = [
            ["ground ai disabled", "disabled"], ["ground ai needs google", "google"], ["ground ai busy", "busy"],
            ["ground ai daily limit", "daily"], ["ground ai budget", "budget"],
            ["permission denied", "failed"], ["room not running", "failed"], ["text must be 1-200 characters", "failed"],
        ] as const;
        for (const [message, reason] of cases) expect(groundPlanRefusal({ code: 7, message }), message).toBe(reason);
        expect(groundPlanRefusal(null)).toBe("failed");
        expect(groundPlanRefusal(new Error("socket closed"))).toBe("failed");
        expect(groundPlanRefusal({ message: 5 })).toBe("failed");
    });
});

describe("planForward", () => {
    test("カメラの向きを、4 方向に丸める", () => {
        expect(planForward(0, -5)).toEqual([0, -1]);
        expect(planForward(0.3, 2)).toEqual([0, 1]);
        expect(planForward(4, 1)).toEqual([1, 0]);
        expect(planForward(-4, -3.9)).toEqual([-1, 0]);
    });

    test("ちょうど斜めは、前後 (z) に寄せる。向きがなければ北", () => {
        expect(planForward(1, 1)).toEqual([0, 1]);
        expect(planForward(-1, -1)).toEqual([0, -1]);
        expect(planForward(0, 0)).toEqual([0, -1]);
        expect(planForward(Number.NaN, 1)).toEqual([0, -1]);
    });
});
