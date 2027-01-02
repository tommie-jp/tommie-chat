import { describe, expect, test } from "vitest";
import { packHex, packRgb, parseHexColor, rasterizeTopView, spriteReach, stampSprite, TOP_PAINT, type MapWindow, type TopShape } from "../src/TopView";

const RED = [1, 0, 0, 1];
const BLUE = [0, 0, 1, 1];

/** 高さ y の、x が x0〜x1、z が z0〜z1 の四角 (三角形 2 枚) */
function rect(x0: number, x1: number, z0: number, z1: number, y: number, color: number[], paint: number = TOP_PAINT.plain): TopShape {
    return {
        positions: [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1],
        indices: [0, 1, 2, 0, 2, 3],
        colors: [color, color, color, color].flat(),
        paints: [paint, paint, paint, paint],
    };
}

/** 高さ y の、x と z が from〜to の四角 */
function quad(from: number, to: number, y: number, color: number[], paint: number = TOP_PAINT.plain): TopShape {
    return rect(from, to, from, to, y, color, paint);
}

function join(...shapes: TopShape[]): TopShape {
    const out = { positions: [] as number[], indices: [] as number[], colors: [] as number[], paints: [] as number[] };
    for (const shape of shapes) {
        const first = out.positions.length / 3;
        out.positions.push(...Array.from(shape.positions));
        out.indices.push(...Array.from(shape.indices, (index) => first + index));
        out.colors.push(...Array.from(shape.colors));
        out.paints.push(...Array.from(shape.paints!));
    }
    return out;
}

/** 一辺 size マスの部屋の全部を写す窓 */
function windowOf(size: number): MapWindow {
    return { pixels: new Uint32Array(size * size), width: size, height: size, u0: 0, v0: 0, half: size / 2 };
}

/** 塗られた画素の位置。[右へ, 下へ] */
function paintedOf({ pixels, width }: MapWindow): [number, number][] {
    return [...pixels].flatMap((pixel, at) => pixel === 0 ? [] : [[at % width, Math.floor(at / width)] as [number, number]]);
}

describe("色の並び", () => {
    test("ImageData と同じ並び (下位から R・G・B・A) で、透けない", () => {
        expect(packRgb(0x11, 0x22, 0x33)).toBe(0xff332211);
        expect(packHex(0x112233)).toBe(0xff332211);
    });

    test("#rrggbb を数にする。読めなければ白", () => {
        expect(parseHexColor("#5fBF4a")).toBe(0x5fbf4a);
        expect(parseHexColor("red")).toBe(0xffffff);
    });
});

describe("rasterizeTopView", () => {
    test("形がちょうど収まる範囲を、すき間なく塗る", () => {
        const sprite = rasterizeTopView(quad(-1, 3, 0, RED), { cells: 4 });
        expect([sprite.minX, sprite.maxX, sprite.minZ, sprite.maxZ]).toEqual([-1, 3, -1, 3]);
        expect([...sprite.pixels]).toEqual(Array(16).fill(packRgb(255, 0, 0)));
        expect(sprite.size).toBe(4);
        expect(sprite.radius).toBeCloseTo(Math.hypot(3, 3));
    });

    test("重なる所は、いちばん高い面の色にする", () => {
        const shape = join(quad(0, 4, 0, RED), quad(0, 2, 1, BLUE));
        const sprite = rasterizeTopView(shape, { cells: 4, relief: 0 });
        const blue = packRgb(0, 0, 255);
        const red = packRgb(255, 0, 0);
        expect([...sprite.pixels]).toEqual([blue, blue, red, red, blue, blue, red, red, red, red, red, red, red, red, red, red]);
    });

    test("低い所ほど暗くして、高さを分からせる", () => {
        const sprite = rasterizeTopView(join(quad(0, 4, 0, RED), quad(0, 2, 2, RED)), { cells: 2, relief: 0.5 });
        expect(sprite.pixels[0] & 0xff).toBe(255); // いちばん高い所は元の色
        expect(sprite.pixels[3] & 0xff).toBe(128); // いちばん低い所は半分の明るさ
    });

    test("平らな形は、暗くしない", () => {
        expect(rasterizeTopView(quad(0, 1, 0.5, RED), { cells: 1 }).pixels[0]).toBe(packRgb(255, 0, 0));
    });

    test("縦の壁は上から見えないので、塗らない", () => {
        const wall: TopShape = { positions: [0, 0, 0, 1, 0, 0, 1, 2, 0], indices: [0, 1, 2], colors: [RED, RED, RED].flat() };
        expect([...rasterizeTopView(wall, { cells: 2 }).pixels]).toEqual([0, 0, 0, 0]);
    });

    test("hole の面は塗らず、下の面も隠す", () => {
        const shape = join(quad(0, 2, 0, RED), quad(0, 1, 1, BLUE, TOP_PAINT.hole));
        const sprite = rasterizeTopView(shape, { cells: 2, relief: 0 });
        expect([...sprite.pixels]).toEqual([0, packRgb(255, 0, 0), packRgb(255, 0, 0), packRgb(255, 0, 0)]);
    });

    test("tinted と recolored の面には、置いた物の色を掛ける印を付ける。recolored は白にする", () => {
        const sprite = rasterizeTopView(join(rect(0, 1, 0, 1, 0, RED, TOP_PAINT.tinted), rect(1, 2, 0, 1, 0, RED, TOP_PAINT.recolored), rect(2, 3, 0, 1, 0, RED)), { cells: 3, bounds: { minX: 0, maxX: 3, minZ: 0, maxZ: 3 } });
        expect([...sprite.pixels.subarray(0, 3)]).toEqual([0xfe0000ff, 0xfeffffff, 0xff0000ff]);
    });

    test("範囲を決めると、その範囲を cells 個に分ける", () => {
        const sprite = rasterizeTopView(quad(0, 0.5, 0, RED), { cells: 2, bounds: { minX: -0.5, maxX: 0.5, minZ: -0.5, maxZ: 0.5 } });
        expect([...sprite.pixels]).toEqual([0, 0, 0, packRgb(255, 0, 0)]); // x も z も正の側だけ
    });
});

describe("stampSprite", () => {
    /** x が 0〜2、z が 0〜1 の赤い四角 */
    const bar = rasterizeTopView(rect(0, 2, 0, 1, 0, RED), { cells: 4 });

    test("北 (-z) を上、東 (-x) を右に写す", () => {
        const out = windowOf(8);
        stampSprite(out, bar, 0, 0, 0, 1);
        // x が 0〜2 は、まん中 (4) から左へ 2 マス。z が 0〜1 は、まん中から下へ 1 マス
        expect(paintedOf(out)).toEqual([[2, 4], [3, 4]]);
    });

    test("置く場所と倍率を反映する", () => {
        const out = windowOf(8);
        stampSprite(out, bar, -2, -3, 0, 2);
        expect(paintedOf(out)).toEqual([[2, 1], [3, 1], [4, 1], [5, 1], [2, 2], [3, 2], [4, 2], [5, 2]]);
    });

    test("向きは、3D の表示 (x' = x cos + z sin、z' = -x sin + z cos) と同じに回す", () => {
        const out = windowOf(8);
        stampSprite(out, bar, 0, 0, Math.PI / 2, 1);
        // (x, z) = (2, 1) の角は (1, -2) へ行く。x が 0〜1 は左へ 1 マス、z が -2〜0 は上へ 2 マス
        expect(paintedOf(out)).toEqual([[3, 2], [3, 3]]);
    });

    test("窓の外は写さない", () => {
        const out: MapWindow = { pixels: new Uint32Array(4), width: 2, height: 2, u0: 3, v0: 3, half: 4 };
        stampSprite(out, bar, 0, 0, 0, 1);
        expect([...out.pixels]).toEqual([0, 0, packRgb(255, 0, 0), 0]); // (3, 4) だけが窓に入る
        stampSprite(out, bar, 100, 100, 0, 1);
        expect(paintedOf(out)).toHaveLength(1);
    });

    test("1 マスより細い向きは、1 マスに広げて写す。太い向きは広げない", () => {
        const plank = rasterizeTopView(rect(-2, 2, -0.1, 0.1, 0, RED), { cells: 4 }); // 幅 4、奥行き 0.2
        const out = windowOf(8);
        stampSprite(out, plank, 0, 0, 0, 1); // マスの境目に置く。画素のまん中は、どれも板の外
        expect(paintedOf(out)).toEqual([[2, 3], [3, 3], [4, 3], [5, 3]]); // 境目の両側のうち、片方の 1 列だけ
        const big = windowOf(8);
        stampSprite(big, plank, 0, 0.5, 0, 10); // 10 倍にすると奥行きが 2 マスになり、そのままの太さで写る
        expect(new Set(paintedOf(big).map(([, v]) => v))).toEqual(new Set([3, 4]));
    });

    test("届く距離は、広げた分も入れる", () => {
        const plank = rasterizeTopView(rect(-2, 2, -0.1, 0.1, 0, RED), { cells: 4 });
        expect(spriteReach(plank, 1)).toBeCloseTo(Math.hypot(2, 0.5));
        expect(spriteReach(plank, 10)).toBeCloseTo(Math.hypot(20, 1));
        expect(spriteReach(plank, 10)).toBeCloseTo(plank.radius * 10);
    });

    test("置いた物の色は、印の付いた所だけに掛ける", () => {
        const sprite = rasterizeTopView(join(rect(0, 1, 0, 1, 0, [1, 1, 1, 1], TOP_PAINT.tinted), rect(1, 2, 0, 1, 0, [1, 1, 1, 1])), { cells: 2, bounds: { minX: 0, maxX: 2, minZ: 0, maxZ: 2 } });
        const out = windowOf(4);
        stampSprite(out, sprite, 0, 0, 0, 1, 0x804020);
        expect(out.pixels[2 * 4 + 1]).toBe(packRgb(0x80, 0x40, 0x20)); // x が 0〜1 は tinted
        expect(out.pixels[2 * 4 + 0]).toBe(packRgb(255, 255, 255)); // x が 1〜2 は元の色
    });

    test("写した画素は、印によらず透けない", () => {
        const sprite = rasterizeTopView(quad(0, 1, 0, RED, TOP_PAINT.tinted), { cells: 1 });
        const out = windowOf(2);
        stampSprite(out, sprite, 0, 0, 0, 1);
        expect(out.pixels[2] >>> 24).toBe(255);
    });
});
