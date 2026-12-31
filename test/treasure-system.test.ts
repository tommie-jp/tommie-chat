import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TreasureSystem, parseTreasure, parseTreasureClaim, type Treasure, type TreasureClaim } from "../src/TreasureSystem";

const first: Treasure = { id: "first", x: 17.5, z: -22.5, waitMs: 0 };
const taken: TreasureClaim = { claimed: true, waitMs: 30000, restMs: 0, gold: 300 };

function setup(fetched: Treasure | null | (() => Promise<Treasure | null>), result: TreasureClaim | null = taken) {
    const box = { show: vi.fn(), hide: vi.fn(), open: vi.fn(), refill: vi.fn(), showRest: vi.fn() };
    const fetchTreasure = typeof fetched === "function" ? fetched : async () => fetched;
    const claim = vi.fn(async (_id: string): Promise<TreasureClaim | null> => result);
    const onFound = vi.fn();
    return { sys: new TreasureSystem(box, fetchTreasure, claim, onFound), box, claim, onFound };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("TreasureSystem", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test("部屋の宝を、閉じた箱で表示する", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        expect(box.show).toHaveBeenCalledWith(17.5, -22.5, false);
    });

    test("離れていれば取らない", async () => {
        const { sys, claim } = setup(first);
        await sys.load(0);
        sys.update(17.5, -20.9);
        await flush();
        expect(claim).not.toHaveBeenCalled();
    });

    test("1.5 マス以内に来たら 1 度だけ取り、箱を消さずにふたを開けて知らせる", async () => {
        const { sys, box, claim, onFound } = setup(first);
        await sys.load(0);
        box.hide.mockClear();
        for (let i = 0; i < 5; i++) sys.update(17.5, -21.1);
        await flush();
        sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(1);
        expect(claim).toHaveBeenCalledWith("first");
        expect(box.open).toHaveBeenCalledTimes(1);
        expect(box.open).toHaveBeenCalledWith(true);
        expect(box.hide).not.toHaveBeenCalled();
        expect(onFound.mock.calls).toEqual([[300]]); // 増えた後の所持数
    });

    test("30 秒後に金貨が戻り、離れてから近づけばまた取れる", async () => {
        const { sys, box, claim, onFound } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await vi.advanceTimersByTimeAsync(29999);
        sys.update(0, 0);
        sys.update(17.5, -22.5);
        expect(box.refill).not.toHaveBeenCalled();
        expect(claim).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        expect(box.refill).toHaveBeenCalledTimes(1);
        sys.update(0, 0);
        sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(2);
        expect(onFound).toHaveBeenCalledTimes(2);
    });

    test("そばに立ったままなら、金貨が戻っても取り続けない", async () => {
        const { sys, claim } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await vi.advanceTimersByTimeAsync(30000);
        for (let i = 0; i < 5; i++) sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(1);
    });

    test("空の間に入室したら、空の箱を出し、残り時間がたつと金貨を戻す", async () => {
        const { sys, box, claim } = setup({ ...first, waitMs: 12000 });
        await sys.load(0);
        expect(box.show).toHaveBeenCalledWith(17.5, -22.5, true);
        sys.update(17.5, -22.5);
        expect(claim).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(12000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("取ろうとしたら空だったときは、知らせずに箱を開け、残り時間がたつと金貨を戻す", async () => {
        const { sys, box, onFound } = setup(first, { claimed: false, waitMs: 8000, restMs: 0, gold: null });
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        expect(box.open).toHaveBeenCalledWith(false);
        expect(onFound).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(8000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("取ってから 2 分たっていなければ、残り時間を知らせ、離れてから近づくまで聞き直さない", async () => {
        const { sys, box, claim, onFound } = setup(first, { claimed: false, waitMs: 0, restMs: 45000, gold: null });
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        expect(box.showRest).toHaveBeenCalledWith(45000);
        expect(box.open).not.toHaveBeenCalled();
        expect(onFound).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10000);
        sys.update(17.5, -22.5);
        expect(claim).toHaveBeenCalledTimes(1);
        sys.update(0, 0);
        sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(2);
    });

    test("サーバーが離れていると答えたら、少し待ってからやり直す", async () => {
        const { sys, box, claim } = setup(first, { claimed: false, waitMs: 0, restMs: 0, gold: null });
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        sys.update(17.5, -22.5);
        expect(claim).toHaveBeenCalledTimes(1);
        expect(box.open).not.toHaveBeenCalled();
        expect(box.showRest).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3000);
        sys.update(17.5, -22.5);
        expect(claim).toHaveBeenCalledTimes(2);
    });

    test("離れた所でほかの人が取ったら、箱が開き、30 秒後に戻るまで自分も取れない", async () => {
        const { sys, box, claim, onFound } = setup(first);
        await sys.load(0);
        sys.update(0, 0);
        sys.onTaken("first", 30000);
        expect(box.open).toHaveBeenCalledTimes(1);
        expect(box.open).toHaveBeenCalledWith(false);
        expect(onFound).not.toHaveBeenCalled();
        sys.update(17.5, -22.5);
        expect(claim).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30000);
        expect(box.refill).toHaveBeenCalledTimes(1);
        sys.update(0, 0);
        sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(1);
    });

    test("自分が取った知らせが、取得の返事より後に届いても、開け直さない", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        sys.onTaken("first", 30000);
        expect(box.open.mock.calls).toEqual([[true]]);
    });

    test("自分が取った知らせが、取得の返事より先に届いても、札を出し、金貨は 1 度だけ戻す", async () => {
        let reply: (v: TreasureClaim) => void = () => {};
        const { sys, box, claim, onFound } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.onTaken("first", 30000);
        reply(taken);
        await flush();
        expect(box.open).toHaveBeenLastCalledWith(true);
        expect(onFound).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("同時に近づいてほかの人に先を越されたら、箱は 1 度だけ開く", async () => {
        let reply: (v: TreasureClaim) => void = () => {};
        const { sys, box, claim, onFound } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.onTaken("first", 30000);
        reply({ claimed: false, waitMs: 29990, restMs: 0, gold: null });
        await flush();
        expect(box.open.mock.calls).toEqual([[false]]);
        expect(onFound).not.toHaveBeenCalled();
    });

    test("この部屋にない宝の知らせは無視する", async () => {
        const { sys, box } = setup(first);
        sys.onTaken("first", 30000);
        await sys.load(0);
        sys.onTaken("other", 30000);
        expect(box.open).not.toHaveBeenCalled();
    });

    test("空の間に部屋を移ったら、箱をすぐ消し、前の部屋の金貨は戻さない", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        box.hide.mockClear();
        sys.clear();
        expect(box.hide).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60000);
        expect(box.refill).not.toHaveBeenCalled();
    });

    test("返事を待つ間に部屋を移ったら、移った先ではふたを開けず、取れたことだけ知らせる", async () => {
        let reply: (v: TreasureClaim) => void = () => {};
        const { sys, box, claim, onFound } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.clear();
        reply(taken);
        await flush();
        expect(box.open).not.toHaveBeenCalled();
        expect(onFound).toHaveBeenCalledTimes(1);
    });

    test("取得に失敗したら箱を残し、少し待ってからやり直す", async () => {
        const { sys, box, claim, onFound } = setup(first, null);
        await sys.load(0);
        box.hide.mockClear();
        sys.update(17.5, -22.5);
        await flush();
        sys.update(17.5, -22.5);
        expect(claim).toHaveBeenCalledTimes(1);
        expect(box.hide).not.toHaveBeenCalled();

        claim.mockResolvedValue(taken);
        await vi.advanceTimersByTimeAsync(3000);
        sys.update(17.5, -22.5);
        await flush();
        expect(claim).toHaveBeenCalledTimes(2);
        expect(onFound).toHaveBeenCalledTimes(1);
    });

    test("読み込み中に部屋を移ったら、前の部屋の宝は出さない", async () => {
        const resolvers: ((v: Treasure | null) => void)[] = [];
        const { sys, box } = setup(() => new Promise(r => resolvers.push(r)));
        const loads = [sys.load(0), sys.load(1)];
        resolvers[1](null);
        resolvers[0](first);
        await Promise.all(loads);
        expect(box.show).not.toHaveBeenCalled();
    });

    test("ログアウトで箱が消え、近くにいても取らない", async () => {
        const { sys, box, claim } = setup(first);
        await sys.load(0);
        box.hide.mockClear();
        sys.clear();
        sys.update(17.5, -22.5);
        await flush();
        expect(box.hide).toHaveBeenCalled();
        expect(claim).not.toHaveBeenCalled();
    });
});

describe("サーバーの応答の読み取り", () => {
    test("宝を取り出す", () => {
        expect(parseTreasure({ treasure: first })).toEqual(first);
    });

    test("宝がない、または形が違う応答は null にする", () => {
        for (const bad of [
            null, {}, { treasure: null }, { treasure: { ...first, id: 1 } }, { treasure: { ...first, x: "0" } },
            { treasure: { ...first, waitMs: undefined } }, { treasure: { ...first, waitMs: -1 } },
        ]) {
            expect(parseTreasure(bad)).toBeNull();
        }
    });

    test("取った結果を読み、形が違えば null にする", () => {
        expect(parseTreasureClaim(taken)).toEqual(taken);
        const refused = { claimed: false, waitMs: 0, restMs: 45000 };
        expect(parseTreasureClaim(refused)).toEqual({ ...refused, gold: null });
        for (const bad of [
            null, {}, { claimed: true }, { ...taken, claimed: "true" }, { ...taken, waitMs: "1" }, { ...taken, restMs: undefined },
            { ...taken, gold: undefined }, { ...taken, gold: "300" },
        ]) {
            expect(parseTreasureClaim(bad)).toBeNull();
        }
    });
});
