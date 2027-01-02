import { afterEach, describe, expect, test, vi } from "vitest";
import {
    GroundTileSystem, groundEditFailure, groundEditMessage, parseGroundEditReply, parseGroundPatch, parseGroundState, parseGroundTiles,
    type GroundPatch, type GroundState, type GroundTiles,
} from "../src/GroundTiles";

const models = ["", "tile_grass", "tile_pathStraight", "tile_riverOpen"];
const road: GroundTiles = { tileSize: 2, defaultTile: "tile_grass", tiles: [{ x: 0, z: -3, model: "tile_pathStraight", rot: 1 }] };
const empty: GroundTiles = { tileSize: 1, defaultTile: null, tiles: [] };

describe("parseGroundTiles", () => {
    test("番号をモデルの名前に直して取り出す", () => {
        expect(parseGroundTiles({ tileSize: 2, models, default: 3, tiles: [[0, -3, 2, 1], [-4, 5, 1, 0]] })).toEqual({
            tileSize: 2,
            defaultTile: "tile_riverOpen",
            tiles: [{ x: 0, z: -3, model: "tile_pathStraight", rot: 1 }, { x: -4, z: 5, model: "tile_grass", rot: 0 }],
        });
    });

    test("形が違うタイルと、何も置かない 0 番は除く", () => {
        const bad = [null, [0, 0, 2], [0.5, 0, 2, 0], [0, 0, 2, 4], [0, 0, 2, -1], [0, 0, 4, 0], [0, 0, 0, 0], [0, "0", 2, 0], [0, 0, 1.5, 0]];
        expect(parseGroundTiles({ tileSize: 2, models, default: 1, tiles: [...bad, [0, -3, 2, 1]] })).toEqual(road);
    });

    test("デフォルトの番号がないか、表になければ、警告して草にする", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        for (const number of [undefined, null, "3", 0, 99]) {
            expect(parseGroundTiles({ tileSize: 2, models, default: number, tiles: [] }).defaultTile, String(number)).toBe("tile_grass");
        }
        expect(warn).toHaveBeenCalledTimes(5);
        warn.mockRestore();
    });

    test("大きさか名前の表がおかしければ、空にする", () => {
        const tiles = [[0, -3, 2, 1]];
        for (const data of [null, { tiles }, { tileSize: 0, models, tiles }, { tileSize: 1.5, models, tiles }, { tileSize: 2, models: "x", tiles },
            { tileSize: 2, models, tiles: 1 }]) {
            expect(parseGroundTiles(data).tiles, JSON.stringify(data)).toEqual([]);
        }
        expect(parseGroundTiles({ tileSize: 2, models: ["", 7, "tile_pathStraight", "tile_grass"], default: 3, tiles: [[0, 0, 1, 0], ...tiles] })).toEqual(road);
    });
});

describe("parseGroundState", () => {
    test("タイルに加えて、番号の表・版・編集できるかを取り出す", () => {
        const state = parseGroundState({ tileSize: 2, models, default: 1, tiles: [[0, -3, 2, 1]], rev: 1767290000123, canEdit: true });
        expect(state).toEqual({ ground: road, models, rev: 1767290000123, canEdit: true, undoSteps: 0, canPlan: false });
        expect(parseGroundState({ tileSize: 2, models, default: 1, tiles: [], undo: 3 }).undoSteps).toBe(3);
    });

    test("版と編集できるかがなければ、0 と false にする", () => {
        for (const extra of [{}, { rev: "5", canEdit: "true" }, { rev: 1.5, canEdit: 1 }, { rev: null, canEdit: null }]) {
            expect(parseGroundState({ tileSize: 2, models, default: 1, tiles: [], ...extra }), JSON.stringify(extra)).toMatchObject({ rev: 0, canEdit: false });
        }
        for (const undo of ["3", 1.5, -1, null, true]) {
            expect(parseGroundState({ tileSize: 2, models, default: 1, tiles: [], undo }).undoSteps, JSON.stringify(undo)).toBe(0);
        }
        expect(parseGroundState(null)).toEqual({ ground: empty, models: [], rev: 0, canEdit: false, undoSteps: 0, canPlan: false });
    });
});

describe("parseGroundPatch", () => {
    test("形が合っていれば、そのまま取り出す", () => {
        const patch = { worldId: 3, rev: 58, tiles: [[0, -3, 2, 1], [1, -3, 0, 0]] };
        expect(parseGroundPatch(patch)).toEqual(patch);
        expect(parseGroundPatch({ worldId: 3, rev: 58, tiles: [] })).toEqual({ worldId: 3, rev: 58, tiles: [] });
    });

    test("形が違えば null", () => {
        const tiles = [[0, -3, 2, 1]];
        for (const data of [null, "x", { rev: 1, tiles }, { worldId: 3, tiles }, { worldId: 3, rev: 1 }, { worldId: 3, rev: 1.5, tiles }, { worldId: "3", rev: 1, tiles },
            { worldId: 3, rev: 1, tiles: [[0, -3, 2]] }, { worldId: 3, rev: 1, tiles: [[0, -3, 2, 0.5]] }, { worldId: 3, rev: 1, tiles: [null] }]) {
            expect(parseGroundPatch(data), JSON.stringify(data)).toBeNull();
        }
    });
});

describe("GroundTileSystem", () => {
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    /** fetch が返す地面に、番号の表と版 (rev) を付けて渡す */
    const setup = (fetch: (worldId: number) => Promise<GroundTiles | null>, rev: () => number = () => 0, canEdit = false, undoSteps: () => number = () => 0, canPlan = false) => {
        const view = { set: vi.fn(), patch: vi.fn() };
        const onCanEdit = vi.fn();
        const onUndoSteps = vi.fn();
        const onCanPlan = vi.fn();
        const fetchTiles = vi.fn(async (worldId: number): Promise<GroundState | null> => {
            const ground = await fetch(worldId);
            return ground && { ground, models, rev: rev(), canEdit, undoSteps: undoSteps(), canPlan };
        });
        return { sys: new GroundTileSystem(view, fetchTiles, onCanEdit, onUndoSteps, onCanPlan), view, fetchTiles, onCanEdit, onUndoSteps, onCanPlan };
    };

    test("部屋のタイルを読み込んで敷く", async () => {
        const { sys, view, fetchTiles } = setup(async () => road);
        await sys.load(0);
        expect(fetchTiles).toHaveBeenCalledWith(0);
        expect(view.set).toHaveBeenLastCalledWith(road);
    });

    test("同じ部屋で読み直すと、敷いたタイルを消さずに敷き直す", async () => {
        const { sys, view } = setup(async () => road);
        await sys.load(0);
        view.set.mockClear();
        await sys.load(0);
        expect(view.set.mock.calls).toEqual([[road]]); // モデルの読み込みに失敗していたら、ここでやり直せる
    });

    test("別の部屋へ移ると、読み込みを待たずに前の部屋のタイルを消す", async () => {
        let finish!: (tiles: GroundTiles) => void;
        const { sys, view } = setup((worldId) => (worldId === 0 ? Promise.resolve(road) : new Promise((resolve) => { finish = resolve; })));
        await sys.load(0);
        const moving = sys.load(5);
        expect(view.set).toHaveBeenLastCalledWith(empty);
        finish(empty);
        await moving;
    });

    test("取得できなければ、少し待ってやり直す", async () => {
        vi.useFakeTimers();
        let tries = 0;
        const { sys, view, fetchTiles } = setup(async () => (++tries < 3 ? null : road));
        const loading = sys.load(0);
        await vi.advanceTimersByTimeAsync(6000);
        await loading;
        expect(fetchTiles).toHaveBeenCalledTimes(3);
        expect(view.set).toHaveBeenLastCalledWith(road);
    });

    test("何度やっても取得できなければ、敷いたタイルを残してあきらめる", async () => {
        vi.useFakeTimers();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        let fail = false;
        const { sys, view, fetchTiles } = setup(async () => (fail ? null : road));
        await sys.load(0);
        fail = true;
        const loading = sys.load(0);
        await vi.advanceTimersByTimeAsync(60_000);
        await loading;
        expect(fetchTiles).toHaveBeenCalledTimes(4);
        expect(view.set).toHaveBeenLastCalledWith(road);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test("やり直しを待つ間に部屋を出たら、取り直さない", async () => {
        vi.useFakeTimers();
        const { sys, fetchTiles } = setup(async () => null);
        const loading = sys.load(0);
        await vi.advanceTimersByTimeAsync(1000);
        sys.clear();
        await vi.advanceTimersByTimeAsync(60_000);
        await loading;
        expect(fetchTiles).toHaveBeenCalledTimes(1);
    });

    test("読み込み中に部屋を出たら、古い返事では敷かない", async () => {
        let finish!: (tiles: GroundTiles) => void;
        const { sys, view } = setup(() => new Promise((resolve) => { finish = resolve; }));
        const loading = sys.load(0);
        sys.clear();
        finish(road);
        await loading;
        expect(view.set).toHaveBeenLastCalledWith(empty);
        expect(view.set).not.toHaveBeenCalledWith(road);
    });

    describe("差分", () => {
        const river = { x: 1, z: -3, model: "tile_riverOpen", rot: 2 };
        const patch = (rev: number, tiles: GroundPatch["tiles"], worldId = 3): GroundPatch => ({ worldId, rev, tiles });
        /** 部屋 3 に、版 10 の地面 (road) を読み込んだところ */
        const loaded = async (rev: () => number = () => 10) => {
            const made = setup(async () => ({ ...road, tiles: [...road.tiles] }), rev);
            await made.sys.load(3);
            made.view.set.mockClear();
            made.fetchTiles.mockClear();
            return made;
        };

        test("次の版なら、変わったタイルだけを当てて、その位置を表示に知らせる", async () => {
            const { sys, view, fetchTiles } = await loaded();
            sys.applyPatch(patch(11, [[1, -3, 3, 2]]));
            expect(view.patch.mock.calls).toEqual([[{ ...road, tiles: [road.tiles[0], river] }, [{ x: 1, z: -3 }]]]);
            expect(view.set).not.toHaveBeenCalled(); // 全部は作り直さない
            expect(fetchTiles).not.toHaveBeenCalled(); // 取り直しもしない
        });

        test("番号 0 はタイルを消し、同じ位置は新しいタイルに置き換える", async () => {
            const { sys, view } = await loaded();
            sys.applyPatch(patch(11, [[1, -3, 3, 2]]));
            sys.applyPatch(patch(12, [[0, -3, 0, 0], [1, -3, 2, 0]]));
            expect(view.patch).toHaveBeenLastCalledWith(
                { ...road, tiles: [{ x: 1, z: -3, model: "tile_pathStraight", rot: 0 }] }, [{ x: 0, z: -3 }, { x: 1, z: -3 }],
            );
        });

        test("手元の版以下の知らせは捨てる", async () => {
            const { sys, view, fetchTiles } = await loaded();
            sys.applyPatch(patch(10, [[1, -3, 3, 2]]));
            sys.applyPatch(patch(4, [[1, -3, 3, 2]]));
            expect(view.patch).not.toHaveBeenCalled();
            expect(fetchTiles).not.toHaveBeenCalled();
        });

        test("版が飛んでいたら当てずに、全部を取り直す", async () => {
            let rev = 10;
            const { sys, view, fetchTiles } = await loaded(() => rev);
            rev = 12;
            sys.applyPatch(patch(12, [[1, -3, 3, 2]]));
            expect(view.patch).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(view.set).toHaveBeenCalledTimes(1));
            expect(fetchTiles).toHaveBeenCalledTimes(1);
            // 取り直した後は、その次の版から当てられる
            sys.applyPatch(patch(13, [[1, -3, 3, 2]]));
            expect(view.patch).toHaveBeenCalledTimes(1);
        });

        test("知らない番号や向きがあれば、1 枚も当てずに取り直す", async () => {
            for (const tile of [[1, -3, 9, 0], [1, -3, 3, 4], [1, -3, 3, -1]] as const) {
                const { sys, view, fetchTiles } = await loaded();
                sys.applyPatch(patch(11, [[5, 5, 2, 0], tile]));
                expect(view.patch, String(tile)).not.toHaveBeenCalled();
                await vi.waitFor(() => expect(fetchTiles).toHaveBeenCalledTimes(1));
            }
        });

        test("ほかの部屋の知らせと、部屋にいないときの知らせは無視する", async () => {
            const { sys, view, fetchTiles } = await loaded();
            sys.applyPatch(patch(11, [[1, -3, 3, 2]], 4));
            sys.clear();
            sys.applyPatch(patch(11, [[1, -3, 3, 2]]));
            expect(view.patch).not.toHaveBeenCalled();
            expect(fetchTiles).not.toHaveBeenCalled();
        });

        test("読み込みの途中に届いた知らせは、読み込みが終わってから、版の順に当てる", async () => {
            let finish!: (tiles: GroundTiles) => void;
            const { sys, view, fetchTiles } = setup(() => new Promise((resolve) => { finish = resolve; }), () => 10);
            const loading = sys.load(3);
            sys.applyPatch(patch(12, [[0, -3, 0, 0]])); // 届く順が前後しても、版の順に当てる
            sys.applyPatch(patch(11, [[1, -3, 3, 2]]));
            sys.applyPatch(patch(9, [[7, 7, 2, 0]])); // 取った地面に、もう入っている
            expect(view.patch).not.toHaveBeenCalled();
            finish({ ...road, tiles: [...road.tiles] });
            await loading;
            expect(view.set.mock.calls).toEqual([[empty], [road]]); // 入る前の地面を消してから、取った地面を敷く
            expect(view.patch.mock.calls.map(([ground, changed]) => [ground.tiles, changed])).toEqual([
                [[road.tiles[0], river], [{ x: 1, z: -3 }]],
                [[river], [{ x: 0, z: -3 }]],
            ]);
            expect(fetchTiles).toHaveBeenCalledTimes(1);
        });

        test("読み込みの途中に届いた知らせに抜けがあれば、もう 1 回取り直す", async () => {
            const revs = [10, 12]; // 1 回目に取った地面は版 10、取り直すと版 12
            const { sys, view, fetchTiles } = setup(async () => road, () => revs.shift()!);
            const loading = sys.load(3);
            sys.applyPatch(patch(12, [[1, -3, 3, 2]])); // 11 が届いていない
            await loading;
            await vi.waitFor(() => expect(fetchTiles).toHaveBeenCalledTimes(2));
            await vi.waitFor(() => expect(view.set).toHaveBeenCalledTimes(3)); // 入る前に消す、敷く、取り直して敷く
            expect(view.patch).not.toHaveBeenCalled();
            sys.applyPatch(patch(13, [[1, -3, 3, 2]]));
            expect(view.patch).toHaveBeenCalledTimes(1);
        });

        test("取得できなかった後に知らせが届いたら、取り直す", async () => {
            vi.useFakeTimers();
            vi.spyOn(console, "warn").mockImplementation(() => {});
            let fail = true;
            const { sys, view, fetchTiles } = setup(async () => (fail ? null : road), () => 10);
            const loading = sys.load(3);
            await vi.advanceTimersByTimeAsync(60_000);
            await loading;
            expect(view.set).not.toHaveBeenCalledWith(road);
            fail = false;
            fetchTiles.mockClear();
            sys.applyPatch(patch(10, [[1, -3, 3, 2]]));
            await vi.advanceTimersByTimeAsync(0);
            expect(fetchTiles).toHaveBeenCalledTimes(1);
            expect(view.set).toHaveBeenLastCalledWith(road);
        });
    });

    test("AI に頼めるかどうかが変わったら知らせる。部屋を出たら、頼めなくなる", async () => {
        const { sys, onCanPlan } = setup(async () => road, () => 0, true, () => 0, true);
        await sys.load(3);
        await sys.load(3); // 変わらなければ、知らせない
        expect(onCanPlan.mock.calls).toEqual([[true]]);
        sys.clear();
        expect(onCanPlan.mock.calls).toEqual([[true], [false]]);
    });

    test("AI に頼めるのは、編集できて、サーバーが ai を true にしたときだけ", () => {
        const base = { tileSize: 2, models, default: 1, tiles: [] };
        expect(parseGroundState({ ...base, canEdit: true, ai: true }).canPlan).toBe(true);
        expect(parseGroundState({ ...base, canEdit: true }).canPlan).toBe(false);
        expect(parseGroundState({ ...base, canEdit: true, ai: "true" }).canPlan).toBe(false);
        expect(parseGroundState({ ...base, canEdit: false, ai: true }).canPlan).toBe(false);
    });

    test("編集できるかどうかが変わったら知らせる", async () => {
        const { sys, onCanEdit } = setup(async () => road, () => 0, true);
        expect(sys.canEdit).toBe(false);
        await sys.load(3);
        expect(sys.canEdit).toBe(true);
        expect(sys.tileSize).toBe(2);
        await sys.load(3); // 変わらなければ、知らせない
        expect(onCanEdit.mock.calls).toEqual([[true]]);
        sys.clear();
        expect(sys.canEdit).toBe(false);
        expect(sys.tileSize).toBeNull();
        expect(onCanEdit.mock.calls).toEqual([[true], [false]]);
    });
});

describe("GroundTileSystem の、元に戻せる回数", () => {
    test("読み込むたびに、サーバーの答えた回数を知らせる。部屋を出たら 0 にする", async () => {
        let steps = 2;
        const view = { set: vi.fn(), patch: vi.fn() };
        const onUndoSteps = vi.fn();
        const fetchTiles = async (): Promise<GroundState> => ({ ground: road, models, rev: 0, canEdit: true, undoSteps: steps, canPlan: false });
        const sys = new GroundTileSystem(view, fetchTiles, () => {}, onUndoSteps);
        await sys.load(3); // 入る前に、前の部屋の分を 0 にする
        steps = 0; // 取り直したら、サーバーが再起動していて、戻せる変更がなくなっていた
        await sys.load(3);
        expect(onUndoSteps.mock.calls).toEqual([[0], [2], [0]]);
        steps = 5;
        await sys.load(3);
        sys.clear();
        expect(onUndoSteps.mock.calls).toEqual([[0], [2], [0], [5], [0]]);
    });
});

describe("parseGroundEditReply", () => {
    test("地面を変える RPC の応答から、変わった枚数と、元に戻せる回数を取り出す", () => {
        expect(parseGroundEditReply({ rev: 12, changed: 5, undo: 3 })).toEqual({ result: "ok", changed: 5, undoSteps: 3 });
        expect(parseGroundEditReply({ changed: 0, undo: 0 })).toEqual({ result: "ok", changed: 0, undoSteps: 0 });
    });

    test("形の違う項目は、枚数を 0、回数を「分からない」(null) にする", () => {
        expect(parseGroundEditReply({ rev: 12, changed: 5 })).toEqual({ result: "ok", changed: 5, undoSteps: null }); // 古いサーバー
        for (const data of [null, undefined, "x", {}, { changed: "5", undo: "3" }, { changed: -1, undo: -1 }, { changed: 1.5, undo: 0.5 }]) {
            expect(parseGroundEditReply(data), JSON.stringify(data)).toEqual({ result: "ok", changed: 0, undoSteps: null });
        }
    });
});

describe("groundEditMessage", () => {
    test("断られたら理由を知らせ、うまくいったら何も知らせない", () => {
        for (const isUndo of [false, true]) {
            expect(groundEditMessage({ result: "full", changed: 0, undoSteps: null }, isUndo)).toBe("ground.edit_full");
            expect(groundEditMessage({ result: "failed", changed: 0, undoSteps: null }, isUndo)).toBe("ground.edit_failed");
            expect(groundEditMessage({ result: "ok", changed: 3, undoSteps: 1 }, isUndo)).toBeNull();
        }
    });

    test("元に戻すを押したのに何も戻らなかったときだけ、そう知らせる", () => {
        expect(groundEditMessage({ result: "ok", changed: 0, undoSteps: 0 }, true)).toBe("ground.undo_none");
        expect(groundEditMessage({ result: "ok", changed: 0, undoSteps: 2 }, false)).toBeNull(); // 今と同じ地面を敷いた
    });
});

describe("groundEditFailure", () => {
    test("1 部屋に敷ける枚数を超えて断られたときだけ、full にする", () => {
        expect(groundEditFailure({ code: 7, message: "too many ground tiles in this room" })).toBe("full");
        expect(groundEditFailure({ code: 7, message: "permission denied" })).toBe("failed");
        expect(groundEditFailure({ code: 7, message: "rate limit exceeded" })).toBe("failed");
        for (const error of [null, undefined, "too many ground tiles", { message: 1 }, new Error("socket closed")]) {
            expect(groundEditFailure(error)).toBe("failed");
        }
    });
});
