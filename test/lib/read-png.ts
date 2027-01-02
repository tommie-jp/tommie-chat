import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

/** 8 ビット RGB の PNG を読む。rgb は 1 画素 3 バイトで、上の行から並ぶ */
export function readRgbPng(path: string): { width: number; height: number; rgb: Uint8Array } {
    const png = readFileSync(path);
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    if (png[24] !== 8 || png[25] !== 2) throw new Error(`${path}: 8 ビット RGB の PNG ではありません`);
    const parts: Buffer[] = [];
    for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
        if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * 3;
    const rgb = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let i = 0; i < stride; i++) {
            const left = i >= 3 ? rgb[y * stride + i - 3] : 0;
            const up = y > 0 ? rgb[(y - 1) * stride + i] : 0;
            const corner = i >= 3 && y > 0 ? rgb[(y - 1) * stride + i - 3] : 0;
            const guess = left + up - corner;
            const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
            const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
            rgb[y * stride + i] = raw[y * (stride + 1) + 1 + i] + [0, left, up, (left + up) >> 1, paeth][filter];
        }
    }
    return { width, height, rgb };
}
