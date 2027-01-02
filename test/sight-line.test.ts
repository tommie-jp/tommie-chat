import { Ray, Vector3 } from "@babylonjs/core";
import { describe, expect, test } from "vitest";
import { distanceToBlock } from "../src/SightLine";

const rayTo = (from: Vector3, to: Vector3) => new Ray(from, to.subtract(from).normalize());
const only = (bx: number, bz: number) => (x: number, z: number) => x === bx && z === bz;

describe("distanceToBlock", () => {
    test("水平の光線は、ブロックの手前の面までの距離を返す", () => {
        expect(distanceToBlock(rayTo(new Vector3(0.5, 0.5, 0.5), new Vector3(0.5, 0.5, 9)), 100, only(0, 4))).toBeCloseTo(3.5);
        expect(distanceToBlock(rayTo(new Vector3(0.5, 0.5, 0.5), new Vector3(-9, 0.5, 0.5)), 100, only(-3, 0))).toBeCloseTo(2.5);
    });

    test("斜めの光線も、通ったマスのブロックに当たる", () => {
        const ray = rayTo(new Vector3(0, 0.5, 0.2), new Vector3(4, 0.5, 4.2));
        expect(distanceToBlock(ray, 100, only(2, 2))).toBeCloseTo(2 * Math.SQRT2);
        expect(distanceToBlock(ray, 100, only(2, 4))).toBe(Infinity);
    });

    test("上から見下ろすと、ブロックの上の面に当たる。上を越える光線は当たらない", () => {
        expect(distanceToBlock(rayTo(new Vector3(0.5, 5, 0.5), new Vector3(0.5, 0, 0.5)), 100, only(0, 0))).toBeCloseTo(4);
        expect(distanceToBlock(rayTo(new Vector3(0.5, 5, 0.5), new Vector3(0.5, 1.5, 9)), 9, only(0, 4))).toBe(Infinity);
    });

    test("maxDistance より遠いブロックは調べない", () => {
        expect(distanceToBlock(rayTo(new Vector3(0.5, 0.5, 0.5), new Vector3(0.5, 0.5, 9)), 3, only(0, 4))).toBe(Infinity);
    });
});
