import { describe, expect, test } from "vitest";
import { COMPASS, compassPoint, forwardOnMap, toMapPoint, viewOrigin, worldImageSlice, type MapView } from "../src/MinimapProjection";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";

/** 64 マス四方を 256 ピクセルに描く。まん中は (100, 200) */
const view: MapView = { centerX: 100, centerZ: 200, viewSize: 64, mapSize: 256 };

/** キャラクターの向き (playerBox.rotation.y) と、そのとき進む向き。0 で -z を向く */
const headings = [
    { dir: "N", rot: 0, dx: 0, dz: -1 },
    { dir: "E", rot: Math.PI / 2, dx: -1, dz: 0 },
    { dir: "S", rot: Math.PI, dx: 0, dz: 1 },
    { dir: "W", rot: -Math.PI / 2, dx: 1, dz: 0 },
];

/** まん中から見た向き (右が +、下が +) を、長さ 1 にする */
const unit = ([x, y]: readonly [number, number]): [number, number] => [x / Math.hypot(x, y), y / Math.hypot(x, y)];
const expectSame = (actual: readonly [number, number], expected: readonly [number, number]) => {
    expect(actual[0]).toBeCloseTo(expected[0], 5);
    expect(actual[1]).toBeCloseTo(expected[1], 5);
};
const onMap = (dx: number, dz: number): [number, number] => {
    const [x, y] = toMapPoint(view, view.centerX + dx * 16, view.centerZ + dz * 16);
    return unit([x - 128, y - 128]);
};

describe("ミニマップの方位", () => {
    test("北固定では、北 (-z) が上、東 (-x) が右", () => {
        expect(toMapPoint(view, 100, 200)).toEqual([128, 128]);
        expect(toMapPoint(view, 100, 184)).toEqual([128, 64]);
        expect(toMapPoint(view, 84, 200)).toEqual([192, 128]);
    });

    test.each(headings)("$dir の文字と自分の三角は、地図の絵で実際に進む向きを指す", ({ dir, rot, dx, dz }) => {
        const angle = COMPASS.find(({ text }) => text === dir)!.angle;
        expectSame(compassPoint(angle, 0), onMap(dx, dz));
        expectSame(forwardOnMap(rot), onMap(dx, dz));
    });

    test.each(headings)("回転モードでは、$dir を向くとその文字が上に来る", ({ dir, rot }) => {
        const angle = COMPASS.find(({ text }) => text === dir)!.angle;
        expectSame(compassPoint(angle, rot), [0, -1]);
    });
});

test("看板の東西は、方位と合う。湖は +x なので西、農村は -x なので東", () => {
    expect(ja["sign.rpgWest"]).toBe("西：湖（安全）");
    expect(ja["sign.rpgEast"]).toBe("東：農村（安全）");
    expect(en["sign.rpgWest"]).toBe("West: The Lake (safe)");
    expect(en["sign.rpgEast"]).toBe("East: Farm Village (safe)");
});

describe("部屋全体の下絵からの切り出し", () => {
    /** 一辺 1024 マスの部屋。下絵は、北西の角が左上で、1 マスが 1 画素 */
    const WORLD = 1024;

    test("写る範囲の左上は、西 (+x) と北 (-z) の端", () => {
        expect(viewOrigin(view, WORLD)).toEqual([512 - 100 - 32, 200 + 512 - 32]);
    });

    test("部屋の中だけが写るときは、写る範囲をそのまま地図いっぱいに広げる", () => {
        expect(worldImageSlice(view, WORLD)).toEqual({ sx: 380, sy: 680, sw: 64, sh: 64, dx: 0, dy: 0, dw: 256, dh: 256 });
    });

    test("下絵の画素と、toMapPoint の位置がそろう", () => {
        const slice = worldImageSlice(view, WORLD)!;
        const scale = slice.dw / slice.sw;
        // ワールド座標 (90, 210) のマスは、下絵では左から 512 - 90、上から 210 + 512 の所
        const [u, v] = [WORLD / 2 - 90, 210 + WORLD / 2];
        expect([slice.dx + (u - slice.sx) * scale, slice.dy + (v - slice.sy) * scale]).toEqual([...toMapPoint(view, 90, 210)]);
    });

    test("部屋の外にはみ出す分は切り落とし、描く先も同じだけ縮める", () => {
        const corner: MapView = { centerX: 500, centerZ: -500, viewSize: 64, mapSize: 256 }; // 北西の角の近く
        expect(worldImageSlice(corner, WORLD)).toEqual({ sx: 0, sy: 0, sw: 44, sh: 44, dx: 80, dy: 80, dw: 176, dh: 176 });
        const whole: MapView = { centerX: 0, centerZ: 0, viewSize: 2048, mapSize: 256 }; // 部屋より広く写す
        expect(worldImageSlice(whole, WORLD)).toEqual({ sx: 0, sy: 0, sw: 1024, sh: 1024, dx: 64, dy: 64, dw: 128, dh: 128 });
    });

    test("部屋が写らなければ null", () => {
        expect(worldImageSlice({ ...view, centerX: 600 }, WORLD)).toBeNull();
        expect(worldImageSlice({ ...view, centerZ: -600 }, WORLD)).toBeNull();
    });
});
