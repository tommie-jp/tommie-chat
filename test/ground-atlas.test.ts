import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { Color3, FreeCamera, InternalTexture, InternalTextureSource, NullEngine, Scene, Vector3, VertexBuffer, type StandardMaterial, type Texture } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { dirtUv, grassUv, isAtlasPath, pathUv, PIPOYA_GROUND_URL, WHITE_UV } from "../src/GroundAtlas";
import { GroundTileView, TILES_URL } from "../src/GroundTileView";

vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            actual.ImportMeshAsync(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

const SIZE = 4;
const GRASS_Y = 0.03;
const pathNames = [...new Set([...readFileSync("nakama/go_src/ground_tiles.go", "utf8").matchAll(/"(tile_path\w+)"/g)].map(([, name]) => name))];

/** 8 ビット RGB の PNG を読み、uv の所の色を返す関数にする */
function readAtlas(): (uv: readonly [number, number]) => number[] {
    const png = readFileSync(`public${PIPOYA_GROUND_URL}`);
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect([png[24], png[25]]).toEqual([8, 2]);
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
    return ([u, v]) => {
        const at = Math.floor((1 - v) * height) * stride + Math.floor(u * width) * 3;
        return [...out.subarray(at, at + 3)];
    };
}

describe("地面に貼る絵", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const lay = async (model: string, rot: number, atlasUrl: string | null) => {
        const view = new GroundTileView(scene, () => 32, undefined, undefined, TILES_URL, atlasUrl);
        await view.set({ tileSize: SIZE, defaultTile: null, tiles: [{ x: 0, z: 0, model, rot }] });
        const mesh = scene.meshes[0];
        const read = (kind: string) => Array.from(mesh.getVerticesData(kind) ?? []);
        const result = {
            positions: read(VertexBuffer.PositionKind), colors: read(VertexBuffer.ColorKind), uvs: read(VertexBuffer.UVKind),
            indices: Array.from(mesh.getIndices()!), texture: (mesh.material as StandardMaterial).diffuseTexture as Texture | null,
        };
        await view.set({ tileSize: SIZE, defaultTile: null, tiles: [] });
        return result;
    };

    /** 上から見た (x, z) の高さ */
    const heightAt = ({ positions: p, indices }: Awaited<ReturnType<typeof lay>>, x: number, z: number) => {
        let top = -Infinity;
        for (let i = 0; i < indices.length; i += 3) {
            const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
            const d = (p[b + 2] - p[c + 2]) * (p[a] - p[c]) + (p[c] - p[b]) * (p[a + 2] - p[c + 2]);
            if (Math.abs(d) < 1e-9) continue;
            const u = ((p[b + 2] - p[c + 2]) * (x - p[c]) + (p[c] - p[b]) * (z - p[c + 2])) / d;
            const v = ((p[c + 2] - p[a + 2]) * (x - p[c]) + (p[a] - p[c]) * (z - p[c + 2])) / d;
            if (Math.min(u, v, 1 - u - v) >= -1e-6) top = Math.max(top, u * p[a + 1] + v * p[b + 1] + (1 - u - v) * p[c + 1]);
        }
        return top;
    };

    test("サーバーの表にある道のタイルは、すべて絵がある", () => {
        expect(pathNames).toHaveLength(14);
        expect(pathNames.filter((name) => !isAtlasPath(name))).toEqual([]);
    });

    test("絵の道は、ローポリの道と同じ形と向きの所にある", async () => {
        const colorAt = readAtlas();
        const isPath = (uv: readonly [number, number]) => { const [r, g] = colorAt(uv); return r > g; }; // 道は赤が、草は緑が強い
        for (const model of pathNames) {
            for (let rot = 0; rot < 4; rot++) {
                const shape = await lay(model, rot, null);
                // 四方の辺と四隅の近く。まん中は、どの道のタイルでも道
                for (const x of [0.06, 0.45, 0.94]) for (const z of [0.06, 0.45, 0.94]) {
                    const isBed = (x === 0.45 && z === 0.45) || heightAt(shape, x * SIZE, z * SIZE) < GRASS_Y - 0.005;
                    expect(isPath(pathUv(model, rot, x, z)), `${model} 向き ${rot} (${x}, ${z})`).toBe(isBed);
                }
            }
        }
    });

    test("道は平らな 1 枚にして絵を貼る", async () => {
        const { positions, colors, uvs, texture } = await lay("tile_pathBend", 1, PIPOYA_GROUND_URL);
        expect(texture?.url).toBe(PIPOYA_GROUND_URL);
        expect(positions).toHaveLength(4 * 3);
        expect(new Set(colors)).toEqual(new Set([1]));
        for (let i = 0; i < 4; i++) {
            const [u, v] = pathUv("tile_pathBend", 1, positions[i * 3] / SIZE, positions[i * 3 + 2] / SIZE);
            expect([uvs[i * 2], uvs[i * 2 + 1]]).toEqual([expect.closeTo(u, 5), expect.closeTo(v, 5)]);
        }
    });

    test("川は形と頂点の水の色を残し、草には草の絵、岸には土の絵を貼る (水の面の絵は ground-water.test.ts)", async () => {
        const before = await lay("tile_riverBend", 2, null);
        const after = await lay("tile_riverBend", 2, PIPOYA_GROUND_URL);
        expect(after.positions).toEqual(before.positions);
        const shades: Record<string, number> = { "#6CBF55": 1, "#A87850": 1, "#865C3C": 0.8 }; // 草、岸の上、岸の側面
        const seen = new Set<string>();
        for (let i = 0; i < before.positions.length / 3; i++) {
            const color = Color3.FromArray(before.colors, i * 4).toHexString();
            const [x, z] = [before.positions[i * 3] / SIZE, before.positions[i * 3 + 2] / SIZE];
            const uv = color === "#6CBF55" ? grassUv(x, z) : color in shades ? dirtUv(x, z) : WHITE_UV;
            expect([after.uvs[i * 2], after.uvs[i * 2 + 1]], color).toEqual([expect.closeTo(uv[0], 5), expect.closeTo(uv[1], 5)]);
            const want = color in shades ? Array(3).fill(expect.closeTo(shades[color], 5)) : before.colors.slice(i * 4, i * 4 + 3);
            expect(after.colors.slice(i * 4, i * 4 + 3), color).toEqual(want);
            seen.add(color);
        }
        expect([...seen].sort()).toEqual(["#6CBF55", "#7FD0EE", "#865C3C", "#A87850"]);
    });

    test("絵の草の色は、下の平面の色とほぼ同じ", () => {
        const [, hex] = readFileSync("src/GameScene.ts", "utf8").match(/GROUND_COLOR = "(#\w+)"/)!;
        const want = Color3.FromHexString(hex);
        const colorAt = readAtlas();
        const samples = Array.from({ length: 32 * 32 }, (_, i) => colorAt(grassUv((i % 32 + 0.5) / 64, (Math.floor(i / 32) + 0.5) / 64)));
        [want.r, want.g, want.b].forEach((value, k) => {
            const mean = samples.reduce((sum, color) => sum + color[k], 0) / samples.length;
            expect(Math.abs(mean - value * 255)).toBeLessThan(4);
        });
    });

    test("絵を読み込めなければ、警告して、頂点の色だけで敷く", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(engine, "createTexture").mockImplementation((...args: unknown[]) => {
            setTimeout(() => (args[6] as (message: string) => void)("404"), 0);
            return new InternalTexture(engine, InternalTextureSource.Url);
        });
        const { uvs, colors, texture } = await lay("tile_pathBend", 1, PIPOYA_GROUND_URL);
        expect(warn.mock.calls.filter(([message]) => String(message).includes(PIPOYA_GROUND_URL))).toHaveLength(1); // ほかに、水の絵の警告が 1 回出る
        expect(texture).toBeNull();
        expect(uvs).toEqual([]);
        expect(new Set(colors).size).toBeGreaterThan(2);
    });
});
