import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { FreeCamera, NullEngine, Scene, StandardMaterial, Texture, Vector3, VertexBuffer, type Mesh } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LEAVES_MEAN, LEAVES_SIZE, LEAVES_URL, leafUv, WHITE_UV } from "../src/LeafTexture";
import { NatureKitView } from "../src/NatureKitView";
import type { SceneryItem } from "../src/ScenerySystem";

vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            actual.ImportMeshAsync(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

/** 8 ビットの白黒 PNG を読む */
function readGray(path: string): { width: number; rows: number[][] } {
    const data = readFileSync(path);
    const [width, height] = [data.readUInt32BE(16), data.readUInt32BE(20)];
    expect([...data.subarray(24, 26)]).toEqual([8, 0]);
    const parts: Buffer[] = [];
    for (let at = 8; at < data.length;) {
        const size = data.readUInt32BE(at);
        if (data.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(data.subarray(at + 8, at + 8 + size));
        at += size + 12;
    }
    const raw = inflateSync(Buffer.concat(parts));
    const rows: number[][] = [];
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (width + 1)];
        const row: number[] = [];
        for (let x = 0; x < width; x++) {
            const [a, b, c] = [row[x - 1] ?? 0, rows[y - 1]?.[x] ?? 0, rows[y - 1]?.[x - 1] ?? 0];
            const near = [a, b, c].reduce((best, v) => (Math.abs(a + b - c - v) < Math.abs(a + b - c - best) ? v : best), a);
            row.push((raw[y * (width + 1) + 1 + x] + [0, a, b, (a + b) >> 1, near][filter]) & 255);
        }
        rows.push(row);
    }
    return { width, rows };
}

test("画像の平均の明るさと、幹に使う真っ白な点は、プログラムの値と合う", () => {
    const { width, rows } = readGray(`public${LEAVES_URL}`);
    const all = rows.flat();
    expect(all.reduce((sum, v) => sum + v, 0) / all.length / 255).toBeCloseTo(LEAVES_MEAN, 3);
    expect(rows[Math.floor((1 - WHITE_UV[1]) * width)][Math.floor(WHITE_UV[0] * width)]).toBe(255);
});

test.each([["横向き", [1, 0, 0]], ["斜め", [0.6, 0.64, 0.48]], ["真上", [0, 1, 0]], ["真下", [0, -1, 0]]])("%sの面でも、模様の大きさは同じ", (_, normal) => {
    const n = Vector3.FromArray(normal).normalize();
    const along = Vector3.Cross(n, new Vector3(0.3, 0.2, 0.9)).normalize(); // 面に沿った線
    for (const line of [along, Vector3.Cross(n, along)]) {
        const [a, b] = [Vector3.Zero(), line.scale(LEAVES_SIZE)].map((p) => leafUv(p.x, p.y, p.z, n.x, n.y, n.z));
        expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(1, 5);
    }
});

describe("葉に模様を貼った木", () => {
    const tree: SceneryItem = { kind: "tree", model: "tree_default", x: 10, z: 4, rot: 0.5, scale: 3, color: "#a9cc4a" };
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { engine.dispose(); });
    const build = async (hasLeafTexture: boolean, item = tree) => {
        const load = async () => new Texture(null, scene);
        await new NatureKitView(scene, undefined, undefined, hasLeafTexture ? load : null).set([item]);
        return scene.meshes[0] as Mesh;
    };

    test("葉だけに貼り、幹は元の色のまま。葉の色は、画像の平均の分だけ明るくする", async () => {
        const plain = [...(await build(false)).getVerticesData(VertexBuffer.ColorKind)!];
        scene.meshes[0].dispose();
        const mesh = await build(true);
        const [colors, uvs] = [mesh.getVerticesData(VertexBuffer.ColorKind)!, mesh.getVerticesData(VertexBuffer.UVKind)!];
        let [leaves, trunk] = [0, 0];
        for (let i = 0; i < uvs.length / 2; i++) {
            const isTrunk = Math.abs(uvs[i * 2] - WHITE_UV[0]) < 1e-6 && Math.abs(uvs[i * 2 + 1] - WHITE_UV[1]) < 1e-6;
            if (isTrunk) trunk++;
            else leaves++;
            expect(colors[i * 4] * (isTrunk ? 1 : LEAVES_MEAN)).toBeCloseTo(plain[i * 4], 5);
        }
        expect([leaves > 20, trunk > 20]).toEqual([true, true]);
        expect((mesh.material as StandardMaterial).diffuseTexture).not.toBeNull();
    });

    test("原点から遠い木でも、角ごとに法線が少し違う面で模様が伸びない", async () => {
        const mesh = await build(true, { ...tree, model: "tree_pineDefaultA", x: 400, z: -400 });
        const [p, uv, indices] = [mesh.getVerticesData(VertexBuffer.PositionKind)!, mesh.getVerticesData(VertexBuffer.UVKind)!, mesh.getIndices()!];
        let worst = 0;
        for (let i = 0; i < indices.length; i++) {
            const [a, b] = [indices[i], indices[i % 3 === 2 ? i - 2 : i + 1]];
            const length = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]) / LEAVES_SIZE;
            const onImage = Math.hypot(uv[a * 2] - uv[b * 2], uv[a * 2 + 1] - uv[b * 2 + 1]);
            if (onImage > 0) worst = Math.max(worst, Math.abs(onImage - length));
        }
        expect(worst).toBeLessThan(0.1);
    });

    test("画像を読めないときは模様なしの木にし、次に置くときに読み直す", async () => {
        const plain = Array.from((await build(false)).getVerticesData(VertexBuffer.ColorKind)!);
        scene.meshes[0].dispose();
        const load = vi.fn<(scene: Scene) => Promise<Texture | null>>().mockResolvedValueOnce(null).mockResolvedValue(new Texture(null, scene));
        const view = new NatureKitView(scene, undefined, undefined, load);
        await view.set([tree]);
        const [failed] = scene.meshes as Mesh[];
        expect((failed.material as StandardMaterial).diffuseTexture).toBeNull();
        expect(failed.getVerticesData(VertexBuffer.UVKind)).toBeNull();
        expect(Array.from(failed.getVerticesData(VertexBuffer.ColorKind)!)).toEqual(plain);
        await view.set([tree]);
        await view.set([tree]);
        expect((scene.meshes[0].material as StandardMaterial).diffuseTexture).not.toBeNull();
        expect(load).toHaveBeenCalledTimes(2); // 読めた後は使い回す
    });

    test("貼らないときは、画像を読まず、貼る位置も持たない", async () => {
        const mesh = await build(false);
        expect(mesh.getVerticesData(VertexBuffer.UVKind)).toBeNull();
        expect((mesh.material as StandardMaterial).diffuseTexture).toBeNull();
    });
});
