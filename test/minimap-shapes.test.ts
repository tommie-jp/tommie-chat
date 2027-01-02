import { readFileSync } from "node:fs";
import { NullEngine, Scene } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readAtlasPictures } from "../src/AtlasPictures";
import { isKitGrass, TILES_URL } from "../src/GroundTileView";
import { loadKitShapes } from "../src/KitShapes";
import { MinimapShapes, type MinimapShapeSources } from "../src/MinimapShapes";
import { MAP_GRASS_RGB } from "../src/MinimapTerrain";
import { isLeafColor, KIT_URL, TOWN_URL } from "../src/NatureKitView";
import type { SceneryItem } from "../src/ScenerySystem";
import { packHex, type TopShape } from "../src/TopView";
import { atlasReader, turnClockwise } from "./lib/atlas";

vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            actual.ImportMeshAsync(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

const CELLS = 4;
const WATER = 0xffeed07f; // GLB の水の色 #7fd0ee
const item = (kind: string, model?: string): SceneryItem => ({ kind, x: 0, z: 0, rot: 0, scale: 1, color: "#ffffff", ...(model !== undefined && { model }) });
/** 三角形 1 枚の、赤い形 */
const redShape: TopShape = { positions: [0, 0, 0, 2, 0, 0, 0, 0, 2], indices: [0, 1, 2], colors: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1] };

describe("MinimapShapes", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeAll(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });
    afterAll(() => engine.dispose());

    function setup(more: Partial<MinimapShapeSources> = {}) {
        const sources = {
            loadKit: vi.fn((url: string) => loadKitShapes(scene, url)),
            kitUrls: { tree: KIT_URL, kit: KIT_URL, town: TOWN_URL },
            tilesUrl: TILES_URL,
            loadPictures: vi.fn(async (cells: number) => readAtlasPictures(atlasReader(), cells)) as MinimapShapeSources["loadPictures"],
            models: { rock: vi.fn(async () => redShape as TopShape | null) },
            isGrass: isKitGrass,
            isLeaf: isLeafColor,
            onLoaded: vi.fn(),
            ...more,
        };
        const shapes = new MinimapShapes(sources);
        /** 読み込みが count 回終わるまで待つ */
        const loaded = (count: number) => vi.waitFor(() => expect(sources.onLoaded).toHaveBeenCalledTimes(count));
        return { shapes, sources, loaded };
    }

    /** 道が、絵のまん中から見てどちらに寄っているか。[右へ, 下へ]。草の色から遠いマスほど、道が多い */
    function leanOf(picture: Uint32Array): [number, number] {
        const grass = packHex(MAP_GRASS_RGB);
        const far = (pixel: number) => pixel === 0 ? 0 : [0, 8, 16].reduce((sum, shift) => sum + Math.abs(((pixel >> shift) & 0xff) - ((grass >> shift) & 0xff)), 0);
        let [x, y, weight] = [0, 0, 0];
        picture.forEach((pixel, at) => {
            x += ((at % CELLS) + 0.5 - CELLS / 2) * far(pixel);
            y += (Math.floor(at / CELLS) + 0.5 - CELLS / 2) * far(pixel);
            weight += far(pixel);
        });
        return [x / weight, y / weight];
    }

    test("タイルの形と絵は、頼まれてから 1 回だけ読み込む。両方がそろうまで、タイルは描かない", async () => {
        const { shapes, sources, loaded } = setup();
        expect(shapes.tile("tile_pathOpen", 0, CELLS)).toBeUndefined();
        expect(sources.loadKit).not.toHaveBeenCalled();
        shapes.requestTiles(CELLS);
        shapes.requestTiles(CELLS);
        expect(shapes.tile("tile_pathOpen", 0, CELLS)).toBeUndefined();
        await loaded(2);
        expect(sources.loadKit).toHaveBeenCalledTimes(1);
        expect(sources.loadPictures).toHaveBeenCalledTimes(1);
        expect(shapes.tile("tile_pathOpen", 0, CELLS)).toHaveLength(CELLS * CELLS);
    });

    test("道は、絵から読み取った形で描く。道のない所は草のまま、細い道は草の色と混ぜる", async () => {
        const { shapes, loaded } = setup();
        shapes.requestTiles(CELLS);
        await loaded(2);
        const open = shapes.tile("tile_pathOpen", 0, CELLS)!;
        expect(new Set(open).size).toBe(1);
        expect(open[0] >>> 24).toBe(255);
        const straight = shapes.tile("tile_pathStraight", 0, CELLS)!;
        expect([...straight].filter((pixel) => pixel === 0)).toHaveLength(8); // 両側の 2 列は草
        expect([...straight].every((pixel) => pixel === 0 || (pixel !== open[0] && pixel !== packHex(MAP_GRASS_RGB)))).toBe(true);
        expect(shapes.tile("tile_pathStraight", 0, CELLS)).toBe(straight); // 作った絵は使い回す
    });

    test("川は、GLB の形を上から見て描く。草は塗らない", async () => {
        const { shapes, loaded } = setup();
        shapes.requestTiles(CELLS);
        await loaded(2);
        expect([...shapes.tile("tile_riverOpen", 0, CELLS)!]).toEqual(Array(16).fill(WATER));
        expect([...shapes.tile("tile_grass", 0, CELLS)!]).toEqual(Array(16).fill(0));
        expect(shapes.tile("tile_nothing", 0, CELLS)).toBeUndefined();
        const straight = shapes.tile("tile_riverStraight", 0, CELLS)!;
        const waterOf = (pixel: number) => (pixel >> 16) & 0xff; // 水は青が強い
        for (let row = 0; row < CELLS; row++) {
            const blues = [...straight.subarray(row * CELLS, row * CELLS + CELLS)].map(waterOf);
            expect(Math.min(blues[1], blues[2])).toBeGreaterThan(Math.max(blues[0], blues[3]) + 50); // まん中の 2 列が水で、両側は岸と草
        }
        expect([...straight].some((pixel) => pixel === WATER)).toBe(true);
    });

    test.each(["tile_riverEndClosed", "tile_riverBend", "tile_riverSplit", "tile_riverSide"])("%s は、向きが 1 つ進むと、西の辺が北へ回る", async (model) => {
        const { shapes, loaded } = setup();
        shapes.requestTiles(CELLS);
        await loaded(2);
        for (let rot = 0; rot < 4; rot++) {
            const turned = turnClockwise(shapes.tile(model, rot, CELLS)!, CELLS);
            expect([...shapes.tile(model, (rot + 1) % 4, CELLS)!]).toEqual([...turned]);
            expect([...shapes.tile(model, (rot + 3) % 4, CELLS)!]).not.toEqual([...turned]);
        }
    });

    test.each(["tile_pathEnd", "tile_pathBend", "tile_pathSplit"])("%s は、GLB の形で描いても、絵で描いても、道が同じ側に寄る", async (model) => {
        const picture = setup();
        const shape = setup({ loadPictures: null });
        picture.shapes.requestTiles(CELLS);
        shape.shapes.requestTiles(CELLS);
        await picture.loaded(2);
        await shape.loaded(1);
        for (let rot = 0; rot < 4; rot++) {
            const [px, py] = leanOf(picture.shapes.tile(model, rot, CELLS)!);
            const [sx, sy] = leanOf(shape.shapes.tile(model, rot, CELLS)!);
            expect(Math.hypot(px, py)).toBeGreaterThan(0.1);
            expect(Math.hypot(sx, sy)).toBeGreaterThan(0.02);
            const cos = (px * sx + py * sy) / Math.hypot(px, py) / Math.hypot(sx, sy);
            expect(cos).toBeGreaterThan(0.7); // 向きがそろう。GLB の道は少しうねるので、ぴったりは重ならないが、左右を取り違えれば (曲がり角で) 直角になる
        }
    });

    test("絵を読めなければ、道も GLB の形で描く", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { shapes, sources, loaded } = setup({ loadPictures: vi.fn(async () => { throw new Error("読めない"); }) });
        shapes.requestTiles(CELLS);
        await loaded(2);
        expect(console.warn).toHaveBeenCalledTimes(1);
        expect(shapes.tile("tile_pathOpen", 0, CELLS)).toHaveLength(CELLS * CELLS);
        shapes.requestTiles(CELLS); // 次に頼まれたら、やり直す
        expect(sources.loadPictures).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(2));
        expect(sources.onLoaded).toHaveBeenCalledTimes(2); // また読めなくても、描き直させない
        vi.restoreAllMocks();
    });

    test("道の形は、タイルの一辺ごとに読み取って持つ。前の一辺に戻っても、読み直さずに絵で描く", async () => {
        const { shapes, sources, loaded } = setup();
        shapes.requestTiles(CELLS);
        await loaded(2);
        shapes.requestTiles(2);
        expect(shapes.tile("tile_pathStraight", 0, 2)).toBeUndefined(); // 一辺 2 の絵は、まだ読んでいない
        await loaded(3);
        expect(shapes.tile("tile_pathStraight", 0, 2)).toHaveLength(4);
        shapes.requestTiles(CELLS);
        expect(sources.loadPictures).toHaveBeenCalledTimes(2);
        expect([...shapes.tile("tile_pathStraight", 0, CELLS)!].filter((pixel) => pixel === 0)).toHaveLength(8); // 細い道のまま
    });

    test("飾りの絵は、その種類を頼まれてから読み込む。同じ GLB の種類は 1 回で済ませる", async () => {
        const { shapes, sources, loaded } = setup();
        expect(shapes.item(item("tree", "tree_default"))).toBeUndefined();
        shapes.request(new Set(["tree", "kit", "unknown"]));
        await loaded(1);
        expect(sources.loadKit).toHaveBeenCalledTimes(1);
        expect(sources.loadKit).toHaveBeenCalledWith(KIT_URL);
        expect(shapes.item(item("tree", "tree_default"))).toBeDefined();
        expect(shapes.item(item("kit", "tree_default"))).toBeDefined();
        expect(shapes.item(item("kit", "no_such_model"))).toBeUndefined();
        expect(shapes.item(item("town", "castle"))).toBeUndefined(); // 頼まれていない
        expect(shapes.item(item("unknown"))).toBeUndefined();
    });

    test("木は葉だけを、ほかは全体を、置いた物の色で塗れるようにする", async () => {
        const { shapes, loaded } = setup();
        shapes.request(new Set(["tree", "kit"]));
        await loaded(1);
        const alphas = (sprite: { pixels: Uint32Array }) => new Set([...sprite.pixels].map((pixel) => pixel >>> 24));
        const tree = shapes.item(item("tree", "tree_default"))!;
        expect(alphas(tree)).toEqual(new Set([0, 254])); // 上から見えるのは葉だけ
        const top = Math.max(...[...tree.pixels].map((pixel) => pixel & 0xff));
        expect(top).toBeGreaterThan(250); // 葉は白にしておき、置いた木の色をそのまま出す (てっぺんは暗くしない)
        expect(alphas(shapes.item(item("kit", "tree_default"))!)).toEqual(new Set([0, 254]));
        expect(shapes.item(item("tree", "tree_default"))).toBe(tree); // 作った絵は使い回す
        expect(tree.size).toBeGreaterThan(0.5);
    });

    test("1 種類だけのモデルは、その形を読んで絵にする", async () => {
        const { shapes, sources, loaded } = setup();
        shapes.request(new Set(["rock"]));
        shapes.request(new Set(["rock"]));
        await loaded(1);
        expect(sources.models.rock).toHaveBeenCalledTimes(1);
        const rock = shapes.item(item("rock"))!;
        expect([rock.minX, rock.maxX]).toEqual([0, 2]);
        expect(rock.pixels.some((pixel) => pixel === 0xff0000ff)).toBe(true);
    });

    test("読み込めなかった物は描かず、次に頼まれたらやり直す", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const rock = vi.fn<() => Promise<TopShape | null>>().mockRejectedValueOnce(new Error("読めない")).mockResolvedValue(redShape);
        const { shapes, sources, loaded } = setup({ models: { rock } });
        shapes.request(new Set(["rock"]));
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(1));
        expect(shapes.item(item("rock"))).toBeUndefined();
        expect(sources.onLoaded).not.toHaveBeenCalled();
        shapes.request(new Set(["rock"]));
        await loaded(1);
        expect(shapes.item(item("rock"))).toBeDefined();
        vi.restoreAllMocks();
    });
});
