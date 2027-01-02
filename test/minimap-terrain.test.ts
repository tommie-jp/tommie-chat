import { describe, expect, test, vi } from "vitest";
import type { GroundTile, GroundTiles } from "../src/GroundTiles";
import { MAP_GRASS_RGB, MAP_OVERVIEW_STEP, MAP_REGION, MinimapTerrain, shrinkRegion, type TerrainSprites } from "../src/MinimapTerrain";
import type { SceneryItem } from "../src/ScenerySystem";
import { packHex, packRgb, rasterizeTopView, type TopSprite } from "../src/TopView";
import { CHUNK_SIZE } from "../src/WorldConstants";

const GRASS = packHex(MAP_GRASS_RGB);
const DIRT = packRgb(200, 180, 100);
const WATER = packRgb(100, 200, 240);
const TILE = 4;

/** x と z が -half〜half の、白い四角の絵。置いた物の色を掛ける */
function squareSprite(half: number): TopSprite {
    return rasterizeTopView({
        positions: [-half, 0, -half, half, 0, -half, half, 0, half, -half, 0, half], indices: [0, 1, 2, 0, 2, 3],
        colors: Array(16).fill(1), paints: [1, 1, 1, 1],
    }, { cells: 4 });
}

/** 絵の出どころの代わり。tiles は、モデルの名前と向き → 絵 */
function fakeSprites(tiles: Record<string, Uint32Array> = {}, items: Record<string, TopSprite> = {}) {
    return {
        tile: vi.fn((model: string, rot: number) => tiles[`${model}/${rot}`]),
        item: vi.fn(({ kind }: SceneryItem) => items[kind]),
        requestTiles: vi.fn(),
        request: vi.fn(),
    } satisfies TerrainSprites;
}

function setup({ size = 128, sprites = fakeSprites(), chunks = new Map<string, Uint8Array>() } = {}) {
    const room = { size };
    const terrain = new MinimapTerrain(() => room.size, (cx, cz) => chunks.get(`${cx}_${cz}`), sprites);
    /** 区画を描いて、(右へ u, 下へ v) の画素を返す関数にする */
    const paint = (region: number) => {
        const out = new Uint32Array(MAP_REGION * MAP_REGION);
        terrain.paintRegion(region, out);
        const [u0, v0] = terrain.originOf(region);
        return (u: number, v: number) => out[(v - v0) * MAP_REGION + u - u0];
    };
    /** 描き直しの要る区画を、なくなるまで取り出す */
    const takeAll = () => {
        const regions: number[] = [];
        for (let region = terrain.takeDirty(); region >= 0; region = terrain.takeDirty()) regions.push(region);
        return regions.sort((a, b) => a - b);
    };
    return { terrain, room, chunks, sprites, paint, takeAll };
}

const ground = (tiles: GroundTile[]): GroundTiles => ({ tileSize: TILE, defaultTile: "tile_grass", tiles });
const item = (kind: string, x: number, z: number, more: Partial<SceneryItem> = {}): SceneryItem => ({ kind, x, z, rot: 0, scale: 1, color: "#ffffff", ...more });

/** ブロックを 1 個だけ置いたチャンク。(lx, lz) はチャンクの中の位置 */
function chunkWith(lx: number, lz: number, rgb: [number, number, number]): Uint8Array {
    const cells = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * 6);
    cells.set([1, 0, ...rgb, 255], (lx * CHUNK_SIZE + lz) * 6);
    return cells;
}

describe("描き直す区画", () => {
    test("はじめは、全部の区画を描き直す", () => {
        const { terrain, takeAll } = setup({ size: 128 });
        expect(terrain.layout()).toBe(128);
        expect(takeAll()).toEqual([0, 1, 2, 3]);
        expect(terrain.takeDirty()).toBe(-1);
    });

    test("区画に満たない端も、1 つの区画にする", () => {
        expect(setup({ size: 160 }).takeAll()).toHaveLength(9);
    });

    test("範囲を決めると、それに掛かる区画だけを取り出す", () => {
        const { terrain, takeAll } = setup({ size: 256 });
        const shown = { u0: 130, v0: 70, u1: 190, v1: 120 }; // 右から 2 列目の、上から 2 行目だけに掛かる
        expect(terrain.takeDirty(shown)).toBe(1 * 4 + 2);
        expect(terrain.takeDirty(shown)).toBe(-1);
        expect(terrain.takeDirty({ u0: 60, v0: 0, u1: 70, v1: 10 })).toBe(0); // 境目をまたぐと、両方の区画
        expect(terrain.takeDirty({ u0: 60, v0: 0, u1: 70, v1: 10 })).toBe(1);
        expect(takeAll()).toHaveLength(13); // 残りは、範囲を決めずに取り出せる
        expect(terrain.takeDirty({ u0: -500, v0: -500, u1: 2000, v1: 2000 })).toBe(-1); // 部屋の外まで広い範囲でもよい
    });

    test("ブロックが変わったチャンクの区画だけを描き直す。東 (x の小さいほう) が右", () => {
        const { terrain, takeAll } = setup({ size: 128 });
        takeAll();
        terrain.invalidateChunk(0, 7); // x は 0〜16 で東の端、z は 112〜128 で南の端
        expect(takeAll()).toEqual([3]);
        terrain.invalidateChunk(7, 0);
        expect(takeAll()).toEqual([0]);
    });

    test("タイルが変わった所の区画だけを描き直す", () => {
        const { terrain, takeAll } = setup({ size: 128 });
        terrain.setGround(ground([]));
        takeAll();
        terrain.patchGround(ground([{ x: -16, z: 15, model: "tile_pathOpen", rot: 0 }]), [{ x: -16, z: 15 }]); // x は -64〜-60 で東の端、z は 60〜64 で南の端
        expect(takeAll()).toEqual([3]);
        terrain.patchGround(ground([]), [{ x: -1, z: 0 }, { x: 0, z: 0 }]); // 区画の境目をまたぐ
        expect(takeAll()).toEqual([2, 3]);
    });

    test("タイルの大きさが変わったら、全部を描き直す", () => {
        const { terrain, takeAll } = setup({ size: 128 });
        terrain.setGround(ground([]));
        takeAll();
        terrain.patchGround({ ...ground([]), tileSize: 8 }, [{ x: 0, z: 0 }]);
        expect(takeAll()).toHaveLength(4);
    });

    test("部屋の広さが変わったら、区画を作り直して全部を描き直す", () => {
        const { terrain, room, takeAll } = setup({ size: 128 });
        takeAll();
        room.size = 256;
        expect(terrain.layout()).toBe(256);
        expect(takeAll()).toHaveLength(16);
    });

    test("地面・飾りを置き換えたときと、絵を読み込み終えたときは、全部を描き直す", () => {
        const { terrain, takeAll } = setup({ size: 128 });
        for (const change of [() => terrain.setGround(ground([])), () => terrain.setScenery([]), () => terrain.invalidateSprites(), () => terrain.invalidateAll()]) {
            takeAll();
            change();
            expect(takeAll()).toHaveLength(4);
        }
    });
});

describe("区画の絵", () => {
    test("何もない所は草の色", () => {
        const { paint } = setup();
        const at = paint(0);
        expect([at(0, 0), at(63, 63)]).toEqual([GRASS, GRASS]);
    });

    test("ブロックは、その色で 1 マスに描く。北 (z の小さいほう) が上、東 (x の小さいほう) が右", () => {
        const chunks = new Map([["0_0", chunkWith(2, 5, [10, 20, 30])], ["7_7", chunkWith(15, 15, [40, 50, 60])]]);
        const { paint } = setup({ size: 128, chunks });
        expect(paint(1)(127 - 2, 5)).toBe(packRgb(10, 20, 30)); // 北東の区画
        expect(paint(1)(127 - 3, 5)).toBe(GRASS);
        expect(paint(2)(0, 127)).toBe(packRgb(40, 50, 60)); // 南西の角
    });

    test("タイルは、北を上にした絵をそのまま写す。0 の画素は草のまま", () => {
        const picture = new Uint32Array(TILE * TILE);
        picture[0] = DIRT; // 北西の角
        picture[TILE * TILE - 1] = WATER; // 南東の角
        const sprites = fakeSprites({ "tile_pathEnd/1": picture });
        const { terrain, paint } = setup({ size: 128, sprites });
        terrain.setGround(ground([{ x: 0, z: 0, model: "tile_pathEnd", rot: 1 }])); // x も z も 0〜4。地図では、まん中から左へ 4 マス、下へ 4 マス
        const at = paint(2);
        expect(at(60, 64)).toBe(DIRT);
        expect(at(63, 67)).toBe(WATER);
        expect(at(61, 64)).toBe(GRASS);
        expect(sprites.tile).toHaveBeenCalledWith("tile_pathEnd", 1, TILE);
    });

    test("区画の境目をまたがないタイルは、隣の区画に描かない", () => {
        const sprites = fakeSprites({ "tile_pathOpen/0": new Uint32Array(TILE * TILE).fill(DIRT) });
        const { terrain, paint } = setup({ size: 128, sprites });
        terrain.setGround(ground([{ x: -1, z: -1, model: "tile_pathOpen", rot: 0 }])); // まん中の北東
        expect(paint(1)(64, 63)).toBe(DIRT);
        expect(paint(0)(63, 63)).toBe(GRASS);
        expect(paint(3)(64, 64)).toBe(GRASS);
    });

    test("タイルが変わったら、新しいタイルで描く", () => {
        const sprites = fakeSprites({ "tile_pathOpen/0": new Uint32Array(TILE * TILE).fill(DIRT), "tile_riverOpen/0": new Uint32Array(TILE * TILE).fill(WATER) });
        const { terrain, paint } = setup({ size: 128, sprites });
        terrain.setGround(ground([{ x: 0, z: 0, model: "tile_pathOpen", rot: 0 }]));
        expect(paint(2)(62, 65)).toBe(DIRT);
        terrain.patchGround(ground([{ x: 0, z: 0, model: "tile_riverOpen", rot: 0 }, { x: 1, z: 0, model: "tile_pathOpen", rot: 0 }]), [{ x: 0, z: 0 }, { x: 1, z: 0 }]);
        expect([paint(2)(62, 65), paint(2)(58, 65)]).toEqual([WATER, DIRT]);
        terrain.patchGround(ground([]), [{ x: 0, z: 0 }, { x: 1, z: 0 }]);
        expect([paint(2)(62, 65), paint(2)(58, 65)]).toEqual([GRASS, GRASS]);
    });

    test("絵をまだ読み込んでいないタイルと、部屋の外のタイルは描かない", () => {
        const { terrain, paint, sprites } = setup({ size: 128 });
        terrain.setGround(ground([{ x: 0, z: 0, model: "tile_pathOpen", rot: 0 }, { x: 100, z: 0, model: "tile_pathOpen", rot: 0 }]));
        expect(paint(2)(62, 65)).toBe(GRASS);
        expect(sprites.tile).toHaveBeenCalledTimes(1);
    });

    test("タイルを敷いてあるときだけ、絵を読み込ませる", () => {
        const { terrain, sprites } = setup();
        terrain.setGround(ground([]));
        expect(sprites.requestTiles).not.toHaveBeenCalled();
        terrain.setGround(ground([{ x: 0, z: 0, model: "tile_pathOpen", rot: 0 }]));
        expect(sprites.requestTiles).toHaveBeenCalledWith(TILE);
    });

    test("タイルが変わるたびには、絵を頼まない。何もない部屋に初めて敷いたときにだけ頼む", () => {
        const { terrain, sprites } = setup();
        const path: GroundTile = { x: 0, z: 0, model: "tile_pathOpen", rot: 0 };
        terrain.setGround(ground([]));
        terrain.patchGround(ground([path]), [path]);
        expect(sprites.requestTiles).toHaveBeenCalledTimes(1);
        terrain.patchGround(ground([path, { ...path, x: 1 }]), [{ x: 1, z: 0 }]);
        terrain.patchGround(ground([]), [path, { x: 1, z: 0 }]);
        expect(sprites.requestTiles).toHaveBeenCalledTimes(1);
        terrain.patchGround(ground([path]), [path]);
        expect(sprites.requestTiles).toHaveBeenCalledTimes(2);
    });

    test("飾りは、置いた場所に、その色で描く。ブロックより上", () => {
        const chunks = new Map([["3_4", chunkWith(15, 2, [1, 2, 3])]]); // x は -1〜0、z は 2〜3
        const sprites = fakeSprites({}, { rock: squareSprite(1) });
        const { terrain, paint } = setup({ size: 128, sprites, chunks });
        terrain.setScenery([item("rock", 0, 2, { color: "#804020" })]); // x は -1〜1、z は 1〜3
        const at = paint(2);
        expect(at(63, 66)).toBe(packRgb(0x80, 0x40, 0x20));
        expect(at(63, 67)).toBe(GRASS);
        expect(paint(3)(64, 66)).toBe(packRgb(0x80, 0x40, 0x20)); // ブロックの上にも描く
        expect(paint(3)(66, 66)).toBe(GRASS);
        expect(sprites.request).toHaveBeenCalledWith(new Set(["rock"]));
    });

    test("1 マスに満たない飾りは描かない", () => {
        const sprites = fakeSprites({}, { flower: squareSprite(0.5) });
        const { terrain, paint } = setup({ size: 128, sprites });
        terrain.setScenery([item("flower", 0.5, 0.5, { scale: 0.9 }), item("flower", 10.5, 0.5, { scale: 1 })]);
        const at = paint(2);
        expect(at(63, 64)).toBe(GRASS);
        expect(at(53, 64)).toBe(packRgb(255, 255, 255));
    });

    test("細長い飾りは、細い向きを 1 マスに広げて、途切れない線で描く", () => {
        // 幅 8、奥行き 0.2 の板。マスの境目 (z = 10) に置くと、画素のまん中 (z = 9.5 と 10.5) はどれも板の外になる
        const plank = rasterizeTopView({
            positions: [-4, 0, -0.1, 4, 0, -0.1, 4, 0, 0.1, -4, 0, 0.1], indices: [0, 1, 2, 0, 2, 3], colors: Array(16).fill(1),
        }, { cells: 4 });
        const { terrain, paint } = setup({ size: 128, sprites: fakeSprites({}, { fence: plank }) });
        terrain.setScenery([item("fence", -20, 10), item("fence", -40, 30, { rot: Math.PI / 2 })]);
        const at = paint(3); // 南東の区画
        const white = packRgb(255, 255, 255);
        const row = (v: number) => Array.from({ length: 64 }, (_, i) => at(64 + i, v)).filter((pixel) => pixel === white).length;
        const column = (u: number) => Array.from({ length: 64 }, (_, i) => at(u, 64 + i)).filter((pixel) => pixel === white).length;
        // 東西に 8 マス、太さは 1 マス。境目の両側のうち、片方の列だけに出る
        expect([row(72), row(73), row(74), row(75)].sort()).toEqual([0, 0, 0, 8]);
        expect(row(73) + row(74)).toBe(8);
        // 向きを変えると、南北に 8 マス
        expect([column(102), column(103), column(104), column(105)].sort()).toEqual([0, 0, 0, 8]);
        expect(column(103) + column(104)).toBe(8);
    });

    test("絵を読み込み終えたら、その飾りを描く", () => {
        const items: Record<string, TopSprite> = {};
        const { terrain, paint, takeAll } = setup({ size: 128, sprites: fakeSprites({}, items) });
        terrain.setScenery([item("rock", 0, 0)]);
        expect(paint(2)(63, 64)).toBe(GRASS);
        takeAll();
        items.rock = squareSprite(1);
        terrain.invalidateSprites();
        expect(takeAll()).toHaveLength(4);
        expect(paint(2)(63, 64)).toBe(packRgb(255, 255, 255));
    });

    test("飾りを置き換えたら、前の飾りは描かない", () => {
        const { terrain, paint } = setup({ size: 128, sprites: fakeSprites({}, { rock: squareSprite(1) }) });
        terrain.setScenery([item("rock", 0, 0)]);
        terrain.setScenery([]);
        expect(paint(2)(63, 64)).toBe(GRASS);
    });
});

describe("shrinkRegion", () => {
    const SIDE = MAP_REGION / MAP_OVERVIEW_STEP;
    const shrink = (paint: (pixels: Uint32Array) => void) => {
        const pixels = new Uint32Array(MAP_REGION * MAP_REGION).fill(GRASS);
        paint(pixels);
        const out = new Uint32Array(SIDE * SIDE);
        shrinkRegion(pixels, out);
        return out;
    };

    test("草だけの所は、草のまま", () => {
        expect([...shrink(() => {})]).toEqual(Array(SIDE * SIDE).fill(GRASS));
    });

    test("1 マスだけのブロックも、消さずに 1 画素にする", () => {
        const out = shrink((pixels) => { pixels[5 * MAP_REGION + 10] = DIRT; }); // 右へ 10、下へ 5
        expect(out[1 * SIDE + 2]).toBe(DIRT);
        expect([...out].filter((pixel) => pixel !== GRASS)).toHaveLength(1);
    });

    test("まとめるマスのうち、草の色からいちばん遠い色を残す", () => {
        const nearGrass = packRgb(0x50, 0x80, 0x40);
        const out = shrink((pixels) => {
            pixels[0] = nearGrass;
            pixels[MAP_REGION + 1] = WATER;
            pixels[3 * MAP_REGION + 3] = DIRT;
        });
        expect(out[0]).toBe(WATER);
    });
});
