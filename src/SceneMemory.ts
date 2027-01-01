import type { BaseTexture, Geometry } from "@babylonjs/core";

const NS_PER_MS = 1_000_000;
/** RGBA 各 8bit。圧縮テクスチャは実際にはこれより小さい */
const BYTES_PER_PIXEL = 4;
/** ミップマップを全段足すと、元の大きさの 4/3 倍になる */
const MIPMAP_SCALE = 4 / 3;

/** Babylon.js の gpuFrameTimeCounter (ナノ秒) をミリ秒に直す */
export const gpuNsToMs = (ns: number): number => ns / NS_PER_MS;

/** 頂点バッファとインデックスバッファの合計 (バイト)。共有しているバッファは 1 回だけ数える */
export function geometryBytes(geometries: readonly Geometry[]): number {
    const buffers = new Set(geometries.flatMap(g => [
        ...Object.values(g.getVertexBuffers() ?? {}).map(v => v.getBuffer()),
        g.getIndexBuffer(),
    ]));
    return [...buffers].reduce((sum, b) => sum + (b?.capacity ?? 0), 0);
}

/** テクスチャの大きさの概算 (バイト)。中身を共有している物は 1 回だけ数える */
export function textureBytes(textures: readonly BaseTexture[]): number {
    const byContent = new Map(textures.map(t => [t.getInternalTexture(), t]));
    return [...byContent].reduce((sum, [content, t]) => {
        if (!content) return sum;
        const { width, height } = t.getSize();
        return sum + width * height * BYTES_PER_PIXEL * (t.noMipmap ? 1 : MIPMAP_SCALE);
    }, 0);
}
