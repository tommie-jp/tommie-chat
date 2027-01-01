import { describe, expect, test } from "vitest";
import { geometryBytes, gpuNsToMs, textureBytes } from "../src/SceneMemory";

const texture = (internal: object | null, width: number, height: number, noMipmap: boolean) => ({
    noMipmap, getSize: () => ({ width, height }), getInternalTexture: () => internal,
});
const buffer = (capacity: number) => ({ capacity });
const geometry = (vertexBuffers: object[], index: object | null) => ({
    getVertexBuffers: () => Object.fromEntries(vertexBuffers.map((b, i) => [String(i), { getBuffer: () => b }])),
    getIndexBuffer: () => index,
});

describe("デバッグツールの計測値", () => {
    test("GPU の時間は、Babylon.js のナノ秒をミリ秒に直す", () => {
        expect(gpuNsToMs(667737.04)).toBeCloseTo(0.6677, 4);
    });

    test("ジオメトリは実際のバッファの大きさを足す", () => {
        expect(geometryBytes([geometry([buffer(100), buffer(50)], buffer(6))] as never)).toBe(156);
    });

    test("共有しているバッファは 1 回だけ数える", () => {
        const shared = buffer(100);
        expect(geometryBytes([geometry([shared, shared], null), geometry([shared], buffer(6))] as never)).toBe(106);
    });

    test("テクスチャは 1px 4 バイト、ミップマップ付きは 4/3 倍", () => {
        expect(textureBytes([texture({}, 10, 10, true)] as never)).toBe(400);
        expect(textureBytes([texture({}, 30, 10, false)] as never)).toBeCloseTo(1600);
    });

    test("中身を共有しているテクスチャは 1 回だけ数え、中身がまだない物は数えない", () => {
        const shared = {};
        const list = [texture(shared, 10, 10, true), texture(shared, 10, 10, true), texture(null, 10, 10, true)];
        expect(textureBytes(list as never)).toBe(400);
    });
});
