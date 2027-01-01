import { describe, expect, test } from "vitest";
import { blockCorner, COMPASS, compassPoint, forwardOnMap, toMapPoint, type MapView } from "../src/MinimapProjection";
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

    test("ブロックは、置いたマスの上に描く", () => {
        // (100, 200) から 1 マス (4 ピクセル) は、地図では左と下へ広がる
        expect(blockCorner(view, 100, 200)).toEqual([124, 128]);
    });
});

test("看板の東西は、方位と合う。湖は +x なので西、農村は -x なので東", () => {
    expect(ja["sign.rpgWest"]).toBe("西：湖（安全）");
    expect(ja["sign.rpgEast"]).toBe("東：農村（安全）");
    expect(en["sign.rpgWest"]).toBe("West: The Lake (safe)");
    expect(en["sign.rpgEast"]).toBe("East: Farm Village (safe)");
});
