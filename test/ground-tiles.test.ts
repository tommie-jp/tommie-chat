import { afterEach, describe, expect, test, vi } from "vitest";
import { GroundTileSystem, parseGroundTiles, type GroundTiles } from "../src/GroundTiles";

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

describe("GroundTileSystem", () => {
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    const setup = (fetch: (worldId: number) => Promise<GroundTiles | null>) => {
        const view = { set: vi.fn() };
        const fetchTiles = vi.fn(fetch);
        return { sys: new GroundTileSystem(view, fetchTiles), view, fetchTiles };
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
});
