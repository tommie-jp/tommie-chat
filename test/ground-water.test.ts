import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { Color3, FreeCamera, InternalTexture, InternalTextureSource, NullEngine, Scene, Vector3, VertexBuffer, type AbstractMesh, type StandardMaterial, type Texture } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PIPOYA_GROUND_URL } from "../src/GroundAtlas";
import { GroundTileView, TILES_URL } from "../src/GroundTileView";
import { WATER_FRAME_MS, WATER_URLS, waterFrame, waterUv } from "../src/GroundWater";

vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            actual.ImportMeshAsync(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

const SIZE = 4;
const WATER_Y = 0.015;
const WATER_COLOR = "#7FD0EE"; // ground_tiles.glb の水の色
const river = { x: 1, z: -2, model: "tile_riverBend", rot: 2 };

/** 8 ビット RGB の PNG を読み、点ごとの色を返す */
function readRgb(path: string): { width: number; height: number; pixels: number[][] } {
    const png = readFileSync(path);
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect([png[24], png[25]], path).toEqual([8, 2]);
    const parts: Buffer[] = [];
    for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
        if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * 3;
    const out = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let i = 0; i < stride; i++) {
            const left = i >= 3 ? out[y * stride + i - 3] : 0;
            const up = y > 0 ? out[(y - 1) * stride + i] : 0;
            const corner = i >= 3 && y > 0 ? out[(y - 1) * stride + i - 3] : 0;
            const guess = left + up - corner;
            const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
            const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
            out[y * stride + i] = raw[y * (stride + 1) + 1 + i] + [0, left, up, (left + up) >> 1, paeth][filter];
        }
    }
    return { width, height, pixels: Array.from({ length: width * height }, (_, i) => [...out.subarray(i * 3, i * 3 + 3)]) };
}

describe("水面の絵", () => {
    test("4 コマあり、どれも 32px 四方で、絵が違う", () => {
        expect(WATER_URLS).toHaveLength(4);
        const frames = WATER_URLS.map((url) => readRgb(`public${url}`));
        for (const { width, height } of frames) expect([width, height]).toEqual([32, 32]);
        expect(new Set(frames.map(({ pixels }) => pixels.join())).size).toBe(4);
    });

    test("どのコマも、平均の色が地面のタイルの水の色とほぼ同じ", () => {
        const want = Color3.FromHexString(WATER_COLOR);
        for (const url of WATER_URLS) {
            const { pixels } = readRgb(`public${url}`);
            [want.r, want.g, want.b].forEach((value, k) => {
                const mean = pixels.reduce((sum, color) => sum + color[k], 0) / pixels.length;
                expect(Math.abs(mean - value * 255), url).toBeLessThan(2);
            });
        }
    });

    test("コマは WATER_FRAME_MS ごとに次へ進み、4 コマで最初に戻る", () => {
        expect(waterFrame(0)).toBe(0);
        expect(waterFrame(WATER_FRAME_MS - 1)).toBe(0);
        expect(waterFrame(WATER_FRAME_MS)).toBe(1);
        expect(waterFrame(WATER_FRAME_MS * 3.5)).toBe(3);
        expect(waterFrame(WATER_FRAME_MS * 4)).toBe(0);
    });

    test("絵はタイル 1 枚に 2 回ずつ並び、隣のタイルへ切れ目なく続く", () => {
        const [u0, v0] = waterUv(0, 0);
        const [u1, v1] = waterUv(1, 1);
        expect([Math.abs(u1 - u0), Math.abs(v1 - v0)]).toEqual([2, 2]); // 草と道の絵 (タイル 1 枚が 64px) と、ドットの大きさがそろう
        expect(u1).toBeLessThan(u0); // 絵の右は x の減るほう (地面の絵と同じ)
        expect(v1).toBeLessThan(v0); // 絵の下は z の増えるほう
    });
});

describe("水面の表示", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const view = (atlasUrl: string | null = PIPOYA_GROUND_URL) => new GroundTileView(scene, () => 32, undefined, undefined, TILES_URL, atlasUrl);
    const lay = async (tiles: GroundTileView, ...laid: typeof river[]) => tiles.set({ tileSize: SIZE, defaultTile: null, tiles: laid });
    const named = (name: string) => scene.meshes.filter((mesh) => mesh.name === name);
    const read = (mesh: AbstractMesh, kind: string) => Array.from(mesh.getVerticesData(kind) ?? []);
    /** 三角形ごとの、頂点の番号 */
    const triangles = (mesh: AbstractMesh) => {
        const indices = Array.from(mesh.getIndices()!);
        return Array.from({ length: indices.length / 3 }, (_, i) => indices.slice(i * 3, i * 3 + 3));
    };
    const isWaterColor = (colors: number[], vertex: number) => Color3.FromArray(colors, vertex * 4).toHexString() === WATER_COLOR;
    /** 三角形の面積の合計 (上から見た広さ) */
    const area = (mesh: AbstractMesh, faces: number[][]) => {
        const p = read(mesh, VertexBuffer.PositionKind);
        return faces.reduce((sum, [a, b, c]) => sum + Math.abs(
            (p[b * 3] - p[a * 3]) * (p[c * 3 + 2] - p[a * 3 + 2]) - (p[c * 3] - p[a * 3]) * (p[b * 3 + 2] - p[a * 3 + 2])) / 2, 0);
    };
    /** 水の絵の読み込みだけを失敗させる */
    const failWater = () => {
        const create = engine.createTexture.bind(engine);
        vi.spyOn(engine, "createTexture").mockImplementation((...args: Parameters<typeof create>) => {
            if (!String(args[0]).includes("water_")) return create(...args);
            setTimeout(() => (args[6] as (message: string) => void)("404"), 0);
            return new InternalTexture(engine, InternalTextureSource.Url);
        });
    };

    test("川の水の面は、絵を貼った別のメッシュになり、地面のメッシュからは抜ける", async () => {
        // 絵なしで敷いて、水の面の広さを測っておく
        const plain = view(null);
        await lay(plain, river);
        const [before] = named("groundTiles");
        const colors = read(before, VertexBuffer.ColorKind);
        const wet = triangles(before).filter((face) => face.every((vertex) => isWaterColor(colors, vertex)));
        const wetArea = area(before, wet);
        const total = triangles(before).length;
        expect(wetArea).toBeGreaterThan(1);
        expect(named("groundWater")).toHaveLength(0);
        await lay(plain);

        await lay(view(), river);
        const [ground] = named("groundTiles");
        const [water] = named("groundWater");
        const groundColors = read(ground, VertexBuffer.ColorKind);
        expect(triangles(ground).filter((face) => face.every((vertex) => isWaterColor(groundColors, vertex)))).toEqual([]);
        expect(triangles(ground)).toHaveLength(total - wet.length);
        expect(triangles(water)).toHaveLength(wet.length);
        expect(area(water, triangles(water))).toBeCloseTo(wetArea, 4);
        expect((water.material as StandardMaterial).diffuseTexture).not.toBeNull();
        expect(WATER_URLS).toContain(((water.material as StandardMaterial).diffuseTexture as Texture).url);
        expect(water.isPickable).toBe(false);
    });

    test("水のメッシュの頂点は水面の高さにあり、場所から決まる絵の位置を持つ", async () => {
        await lay(view(), river);
        const [water] = named("groundWater");
        const positions = read(water, VertexBuffer.PositionKind);
        const uvs = read(water, VertexBuffer.UVKind);
        expect(uvs).toHaveLength(positions.length / 3 * 2);
        for (let i = 0; i < positions.length / 3; i++) {
            expect(positions[i * 3 + 1]).toBeCloseTo(WATER_Y, 5);
            const [u, v] = waterUv(positions[i * 3] / SIZE, positions[i * 3 + 2] / SIZE);
            expect([uvs[i * 2], uvs[i * 2 + 1]]).toEqual([expect.closeTo(u, 5), expect.closeTo(v, 5)]);
        }
        const xs = positions.filter((_, i) => i % 3 === 0);
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(river.x * SIZE);
        expect(Math.max(...xs)).toBeLessThanOrEqual((river.x + 1) * SIZE);
    });

    test("水の絵は、時間が進むと次のコマに替わり、頂点は書き換えない", async () => {
        const now = vi.spyOn(performance, "now").mockReturnValue(0);
        await lay(view(), river);
        const [water] = named("groundWater");
        const material = water.material as StandardMaterial;
        const shown = () => (material.diffuseTexture as Texture).url;
        const uvs = water.getVerticesData(VertexBuffer.UVKind);
        const seen: (string | null)[] = [];
        for (let frame = 0; frame < 5; frame++) {
            now.mockReturnValue(frame * WATER_FRAME_MS + 1);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            seen.push(shown());
        }
        expect(seen).toEqual([...WATER_URLS, WATER_URLS[0]]);
        expect(water.getVerticesData(VertexBuffer.UVKind)).toBe(uvs);
    });

    test("水のないタイルだけのチャンクには、水のメッシュを作らない", async () => {
        await lay(view(), { x: 0, z: 0, model: "tile_pathBend", rot: 1 });
        expect(named("groundTiles")).toHaveLength(1);
        expect(named("groundWater")).toHaveLength(0);
    });

    test("チャンクごとの水のメッシュは、どれも同じ材質を使う", async () => {
        await lay(view(), river, { ...river, x: 10, z: 10 });
        const waters = named("groundWater");
        expect(waters).toHaveLength(2);
        expect(waters[0].material).toBe(waters[1].material);
        expect(waters[0].material).not.toBe(named("groundTiles")[0].material);
    });

    test("タイルを敷き直すと、前の水のメッシュは消える", async () => {
        const tiles = view();
        await lay(tiles, river);
        expect(named("groundWater")).toHaveLength(1);
        await tiles.patch({ tileSize: SIZE, defaultTile: null, tiles: [{ ...river, model: "tile_pathBend" }] }, [river]);
        expect(named("groundWater")).toHaveLength(0);
        await tiles.patch({ tileSize: SIZE, defaultTile: null, tiles: [river] }, [river]);
        expect(named("groundWater")).toHaveLength(1);
        await lay(tiles);
        expect(scene.meshes).toHaveLength(0);
    });

    test("水だけのタイルを敷いたチャンクも、描くときに失敗しない", async () => {
        await lay(view(), { ...river, model: "tile_riverOpen", rot: 0 });
        expect(triangles(named("groundTiles")[0])).toEqual([]);
        expect(area(named("groundWater")[0], triangles(named("groundWater")[0]))).toBeCloseTo(SIZE * SIZE, 4);
        expect(() => scene.render()).not.toThrow();
    });

    test("草と道の絵を読み込めなければ、水の絵が読めていても、水は頂点の色のまま地面のメッシュに残す", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const create = engine.createTexture.bind(engine);
        vi.spyOn(engine, "createTexture").mockImplementation((...args: Parameters<typeof create>) => {
            if (String(args[0]).includes("water_")) return create(...args);
            setTimeout(() => (args[6] as (message: string) => void)("404"), 0);
            return new InternalTexture(engine, InternalTextureSource.Url);
        });
        await lay(view(), river);
        expect(named("groundWater")).toHaveLength(0);
        expect((named("groundTiles")[0].material as StandardMaterial).diffuseTexture).toBeNull();
    });

    test("水の絵を読み込めなければ、警告して、水は頂点の色のまま地面のメッシュに残す", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        failWater();
        await lay(view(), river);
        expect(warn).toHaveBeenCalledTimes(1); // 4 コマ分を 1 回にまとめる
        expect(warn.mock.calls[0].join(" ")).toContain(WATER_URLS[3]);
        expect(named("groundWater")).toHaveLength(0);
        const [ground] = named("groundTiles");
        const colors = read(ground, VertexBuffer.ColorKind);
        expect(triangles(ground).some((face) => face.every((vertex) => isWaterColor(colors, vertex)))).toBe(true);
        expect((ground.material as StandardMaterial).diffuseTexture).not.toBeNull(); // 草と道の絵は貼る
    });
});
