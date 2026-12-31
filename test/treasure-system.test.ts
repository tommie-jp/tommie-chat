import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TreasureSystem, parseTreasureClaim, parseTreasures, type Treasure, type TreasureClaim } from "../src/TreasureSystem";

const first: Treasure = { id: "chest002", x: 17.5, z: -22.5, waitMs: 0, zombie: false };
const taken: TreasureClaim = { claimed: true, waitMs: 30000, restMs: 0, amount: 70, gold: 300 };

/** 自分が取った額と、ほかの人が取った額 */
const mine = { amount: 70, isMine: true };
const others = { amount: 30, isMine: false };

const makeBox = () => ({ show: vi.fn(), hide: vi.fn(), open: vi.fn(), refill: vi.fn(), showRest: vi.fn(), setNear: vi.fn(), showName: vi.fn() });

function setup(fetched: Treasure | null | (() => Promise<Treasure[]>), result: TreasureClaim | null = taken) {
    const box = makeBox();
    const boxes = [box, makeBox(), makeBox()];
    const createBox = vi.fn(() => boxes[createBox.mock.calls.length - 1]);
    const fetchTreasures = typeof fetched === "function" ? fetched : async () => (fetched ? [fetched] : []);
    const claim = vi.fn(async (_id: string): Promise<TreasureClaim | null> => result);
    const onFound = vi.fn();
    const onFoundElsewhere = vi.fn();
    const sys = new TreasureSystem(createBox, fetchTreasures, claim, onFound, onFoundElsewhere);
    return { sys, box, boxes, createBox, claim, onFound, onFoundElsewhere };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("TreasureSystem", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test("部屋の宝を、閉じた箱で表示する", async () => {
        const { sys, box } = setup(first);
        await sys.load(0);
        expect(box.show).toHaveBeenCalledWith("chest002", 17.5, -22.5, false, false);
    });

    test("タップに当たった箱のうち、いちばん近い箱だけ名前を出し、位置を返す", async () => {
        const { sys, boxes } = setup(async () => [first, { ...first, id: "chest003", x: 27.5 }, { ...first, id: "chest001", x: 7.5 }]);
        await sys.load(0);
        const misses: Record<number, number | null> = { 17.5: 20, 27.5: 5, 7.5: null };
        expect(sys.tap((x) => misses[x])).toEqual({ x: 27.5, z: -22.5 });
        expect(boxes.map((b) => b.showName.mock.calls.length)).toEqual([0, 1, 0]);
        expect(sys.tap(() => null)).toBeNull();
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
        expect(claim).toHaveBeenCalledWith("chest002");
        expect(box.open).toHaveBeenCalledTimes(1);
        expect(box.open).toHaveBeenCalledWith(mine);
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
        expect(box.show).toHaveBeenCalledWith("chest002", 17.5, -22.5, true, false);
        sys.update(17.5, -22.5);
        expect(claim).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(12000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("取ろうとしたら空だったときは、知らせずに箱を開け、残り時間がたつと金貨を戻す", async () => {
        const { sys, box, onFound } = setup(first, { claimed: false, waitMs: 8000, restMs: 0, amount: null, gold: null });
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        expect(box.open).toHaveBeenCalledWith(null);
        expect(onFound).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(8000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("取ってから 2 分たっていなければ、残り時間を知らせ、離れてから近づくまで聞き直さない", async () => {
        const { sys, box, claim, onFound } = setup(first, { claimed: false, waitMs: 0, restMs: 45000, amount: null, gold: null });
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
        const { sys, box, claim } = setup(first, { claimed: false, waitMs: 0, restMs: 0, amount: null, gold: null });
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
        const { sys, box, claim, onFound, onFoundElsewhere } = setup(first);
        await sys.load(0);
        sys.update(0, 0);
        sys.onTaken("chest002", 30000, others);
        expect(box.open).toHaveBeenCalledTimes(1);
        expect(box.open).toHaveBeenCalledWith(others);
        expect(onFoundElsewhere).not.toHaveBeenCalled(); // 遠いので音は鳴らさない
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
        const { sys, box, onFoundElsewhere } = setup(first);
        await sys.load(0);
        sys.update(17.5, -22.5);
        await flush();
        sys.onTaken("chest002", 30000, mine);
        expect(box.open.mock.calls).toEqual([[mine]]);
        expect(onFoundElsewhere).not.toHaveBeenCalled();
    });

    test("自分が取った知らせが、取得の返事より先に届いても、札を出し、金貨は 1 度だけ戻す", async () => {
        let reply: (v: TreasureClaim) => void = () => {};
        const { sys, box, claim, onFound, onFoundElsewhere } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.onTaken("chest002", 30000, mine);
        reply(taken);
        await flush();
        expect(box.open).toHaveBeenLastCalledWith(mine);
        expect(onFound).toHaveBeenCalledTimes(1);
        expect(onFoundElsewhere).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60000);
        expect(box.refill).toHaveBeenCalledTimes(1);
    });

    test("同時に近づいてほかの人に先を越されたら、箱は 1 度だけ開く", async () => {
        let reply: (v: TreasureClaim) => void = () => {};
        const { sys, box, claim, onFound, onFoundElsewhere } = setup(first);
        claim.mockImplementation(() => new Promise(r => { reply = r; }));
        await sys.load(0);
        sys.update(17.5, -22.5);
        sys.onTaken("chest002", 30000, others);
        reply({ claimed: false, waitMs: 29990, restMs: 0, amount: null, gold: null });
        await flush();
        expect(box.open.mock.calls).toEqual([[others]]);
        expect(onFoundElsewhere).toHaveBeenCalledTimes(1);
        expect(onFound).not.toHaveBeenCalled();
    });

    test("自分がほかの画面で取ったときは、自分の色で額を出し、小さい音を鳴らす", async () => {
        const { sys, box, onFound, onFoundElsewhere } = setup(first);
        await sys.load(0);
        sys.update(17.5, -20);
        sys.onTaken("chest002", 30000, mine);
        expect(box.open.mock.calls).toEqual([[mine]]);
        expect(onFoundElsewhere).toHaveBeenCalledTimes(1);
        expect(onFound).not.toHaveBeenCalled();
    });

    test("ほかの人が取った音は、箱から 10 マス以内にいるときだけ鳴らす。額はどこでも出す", async () => {
        for (const [z, times] of [[-12.5, 1], [-12.4, 0]]) {
            const { sys, box, onFoundElsewhere } = setup(first);
            await sys.load(0);
            sys.update(17.5, z);
            sys.onTaken("chest002", 30000, others);
            expect(onFoundElsewhere).toHaveBeenCalledTimes(times);
            expect(box.open.mock.calls).toEqual([[others]]);
        }
    });

    test("この部屋にない宝の知らせは無視する", async () => {
        const { sys, box } = setup(first);
        sys.onTaken("chest002", 30000, others);
        await sys.load(0);
        sys.onTaken("other", 30000, others);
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
        const resolvers: ((v: Treasure[]) => void)[] = [];
        const { sys, box } = setup(() => new Promise(r => resolvers.push(r)));
        const loads = [sys.load(0), sys.load(1)];
        resolvers[1]([]);
        resolvers[0]([first]);
        await Promise.all(loads);
        expect(box.show).not.toHaveBeenCalled();
    });

    test("5 マス以内に入ったときと出たときだけ、箱に知らせる。空の間も同じ", async () => {
        const { sys, box } = setup({ ...first, waitMs: 30000 });
        await sys.load(0);
        for (const z of [-17, -17.4, -17.5, -18, -22.5, -17]) sys.update(17.5, z);
        expect(box.setNear.mock.calls).toEqual([[true], [false]]);
    });

    describe("宝が 3 つある部屋", () => {
        const three: Treasure[] = [first, { ...first, id: "chest001", x: 7.5 }, { ...first, id: "chest003", x: 27.5, waitMs: 5000, zombie: true }];

        test("それぞれの場所と状態で出し、近づいた箱だけを取る", async () => {
            const { sys, boxes, claim } = setup(async () => three);
            await sys.load(0);
            expect(boxes.map((b) => b.show.mock.calls)).toEqual([[["chest002", 17.5, -22.5, false, false]], [["chest001", 7.5, -22.5, false, false]], [["chest003", 27.5, -22.5, true, true]]]);
            sys.update(7.5, -22.5);
            await flush();
            expect(claim.mock.calls).toEqual([["chest001"]]);
            expect(boxes.map((b) => b.open.mock.calls.length)).toEqual([0, 1, 0]);
        });

        test("1 つ取った後も、ほかの箱を取れる", async () => {
            const { sys, claim, onFound } = setup(async () => three);
            await sys.load(0);
            sys.update(7.5, -22.5);
            await flush();
            sys.update(17.5, -22.5);
            await flush();
            expect(claim.mock.calls).toEqual([["chest001"], ["chest002"]]);
            expect(onFound).toHaveBeenCalledTimes(2);
        });

        test("ほかの人が取った箱だけが開き、その箱だけに金貨が戻る", async () => {
            const { sys, boxes } = setup(async () => three.map((t) => ({ ...t, waitMs: 0 })));
            await sys.load(0);
            sys.onTaken("chest003", 30000, others);
            await vi.advanceTimersByTimeAsync(30000);
            expect(boxes.map((b) => b.open.mock.calls.length)).toEqual([0, 0, 1]);
            expect(boxes.map((b) => b.refill.mock.calls.length)).toEqual([0, 0, 1]);
        });

        test("部屋を移ると全部隠し、戻ったときは同じ箱を使い回す", async () => {
            const { sys, boxes, createBox } = setup(async () => three);
            await sys.load(0);
            sys.clear();
            for (const b of boxes) expect(b.hide).toHaveBeenCalled();
            await sys.load(0);
            expect(createBox).toHaveBeenCalledTimes(3);
        });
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
        expect(parseTreasures({ treasures: [first, { ...first, id: "chest001" }] })).toEqual([first, { ...first, id: "chest001" }]);
        expect(parseTreasures({ treasures: [] })).toEqual([]);
    });

    test("形が違う宝は除き、応答の形が違えば空にする", () => {
        for (const bad of [null, {}, { treasures: null }, { treasures: "x" }]) expect(parseTreasures(bad)).toEqual([]);
        const bad = [null, { ...first, id: 1 }, { ...first, x: "0" }, { ...first, waitMs: undefined }, { ...first, waitMs: -1 }];
        expect(parseTreasures({ treasures: [...bad, first] })).toEqual([first]);
    });

    test("取った結果を読み、形が違えば null にする", () => {
        expect(parseTreasureClaim(taken)).toEqual(taken);
        const refused = { claimed: false, waitMs: 0, restMs: 45000 };
        expect(parseTreasureClaim(refused)).toEqual({ ...refused, amount: null, gold: null });
        for (const bad of [
            null, {}, { claimed: true }, { ...taken, claimed: "true" }, { ...taken, waitMs: "1" }, { ...taken, restMs: undefined },
            { ...taken, gold: undefined }, { ...taken, gold: "300" }, { ...taken, amount: undefined },
        ]) {
            expect(parseTreasureClaim(bad)).toBeNull();
        }
    });
});
