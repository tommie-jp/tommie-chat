import { PIPOYA_GROUND_URL, type AtlasRect } from "../../src/GroundAtlas";
import { readRgbPng } from "./read-png";

/** 実物の絵から、四角の中の画素 (RGBA) を取り出す */
export function atlasReader(): (rect: AtlasRect) => Uint8Array {
    const { width, rgb } = readRgbPng(`public${PIPOYA_GROUND_URL}`);
    return ({ left, top, size }) => {
        const out = new Uint8Array(size * size * 4).fill(255);
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) out.set(rgb.subarray(((top + y) * width + left + x) * 3, ((top + y) * width + left + x) * 3 + 3), (y * size + x) * 4);
        }
        return out;
    };
}

/** 絵を、地図の上で時計回りに 90 度回す。西 (左) の列が、北 (上) の行になる */
export function turnClockwise<T extends Float32Array | Uint32Array>(picture: T, cells: number): T {
    return picture.map((_, at) => picture[(cells - 1 - (at % cells)) * cells + Math.floor(at / cells)]) as T;
}
