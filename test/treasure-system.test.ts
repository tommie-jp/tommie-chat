import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TreasureSystem, parseTreasure, type Treasure } from "../src/TreasureSystem";

const first: Treasure = { id: "first", x: 17.5, z: -22.5 };

function setup(fetched: Treasure | null | (() => Promise<Treasure | null>), claimed: boolean | null = true) {
    const box = { show: vi.fn(), hide: vi.fn(), open: vi.fn() };
    const fetchTreasure = typeof fetched === "function" ? fetched : async () => fetched;
    const claim = vi.fn(async (_id: string): Promise<boolean | null> => claimed);
    const onFound = vi.fn();
    return { sys: new TreasureSystem(box, fetchTreasure, claim, onFound), box, claim, onFound };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("TreasureSystem", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test("部屋の宝を表示する", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        expect(box.show).toHaveBeenCalledWith(17.5, -22.5);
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
        expect(box.hide).not.toHaveBeenCalled();
        expect(onFound).toHaveBeenCalledTimes(1);
    });

    test("別のタブで取得済みなら、ふたを開けずに箱を消し、知らせない", async () => {
        const { sys, box, onFound } = setup(first, false);
        await sys.load(0);
        box.hide.mockClear();
        sys.update(17.5, -22.5);
        await flush();
        expect(box.hide).toHaveBeenCalledTimes(1);
        expect(box.open).not.toHaveBeenCalled();
        expect(onFound).not.toHaveBeenCalled();
    });

    test("ふたが開いている間に部屋を移ったら、箱をすぐ消す", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        expect(box.open).toHaveBeenCalledTimes(1);
        box.hide.mockClear();
        void sys.load(1);
        expect(box.hide).toHaveBeenCalledTimes(1);
    });

    test("返事を待つ間に部屋を移ったら、移った先ではふたを開けず、取れたことだけ知らせる", async () => {
        let reply: (v: boolean) => void = () => {};
        const { sys, box, claim, onFound } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.clear();
        reply(true);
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

        claim.mockResolvedValue(true);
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

describe("parseTreasure", () => {
    test("応答から宝を取り出す", () => {
        expect(parseTreasure({ treasure: first })).toEqual(first);
    });

    test("宝がない、または形が違う応答は null にする", () => {
        for (const bad of [null, {}, { treasure: null }, { treasure: { id: 1, x: 0, z: 0 } }, { treasure: { id: "a", x: "0", z: 0 } }]) {
            expect(parseTreasure(bad)).toBeNull();
        }
    });
});
