import { Ray, Vector3 } from "@babylonjs/core";
import { describe, expect, test } from "vitest";
import { createPickShape, nearestHit, pickItem } from "../src/SceneryPick";
import type { SceneryItem } from "../src/ScenerySystem";

const item: SceneryItem = { kind: "tree", x: 10, z: 20, rot: 0, scale: 1, color: "#ffffff" };
/** x が 0〜1、高さ 1 の、z = 0 に立つ直角三角形。右上の半分は空いている */
const wall = createPickShape([{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }]);
/** 手前 (z の小さいほう) から奥へまっすぐ見る */
const look = (x: number, y: number) => new Ray(new Vector3(x, y, 0), new Vector3(0, 0, 1), 1000);

describe("pickItem", () => {
    test("形に当たった物と、そこまでの距離を返す", () => {
        expect(pickItem(look(10.2, 0.2), [item], () => wall)).toMatchObject({ item, isExact: true, distance: 20, height: 1 });
        expect(pickItem(look(12, 0.2), [item], () => wall)).toBeNull();
    });

    test("細い物も選べるよう、形を外れても囲む箱の中なら当たりとする", () => {
        expect(pickItem(look(10.9, 0.9), [item], () => wall)).toMatchObject({ item, isExact: false });
    });

    test("向き・大きさを変えた物にも当たる", () => {
        const turned = { ...item, rot: Math.PI, scale: 3 }; // 左右が逆になり、x は 7〜10 になる
        expect(pickItem(look(8, 0.5), [turned], () => wall)).toMatchObject({ item: turned, isExact: true, distance: 20, height: 3 });
        expect(pickItem(look(12, 0.5), [turned], () => wall)).toBeNull();
    });

    test("重なって見えるときは手前の物を選び、形に当たった物を、箱だけの物より優先する", () => {
        const front = { ...item, z: 10 };
        expect(pickItem(look(10.2, 0.2), [item, front], () => wall)?.item).toBe(front);
        const beside = { ...item, z: 10, x: 9.3 }; // 光線は、この物の空いた所を通る
        expect(pickItem(look(10.2, 0.3), [beside, item], () => wall)?.item).toBe(item);
    });

    test("目の後ろの物と、形をまだ読み込んでいない物は選ばない", () => {
        expect(pickItem(look(10.2, 0.2), [{ ...item, z: -20 }], () => wall)).toBeNull();
        expect(pickItem(look(10.2, 0.2), [item], () => undefined)).toBeNull();
    });
});

test("nearestHit は、null を除いていちばん手前を返す", () => {
    const hit = { item, distance: 5, isExact: true, height: 1 };
    expect(nearestHit([null, { ...hit, distance: 9 }, hit, { ...hit, distance: 1, isExact: false }])).toBe(hit);
    expect(nearestHit([null])).toBeNull();
});
