import { FreeCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { CHEST_TARGET, approach, besideChest, tapMissPx } from "../src/TapTarget";

describe("tapMissPx", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 400, renderHeight: 800, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        const camera = new FreeCamera("cam", new Vector3(0, 0.35, 0), scene);
        camera.setTarget(new Vector3(0, 0.35, 10));
        scene.updateTransformMatrix(true);
    });
    afterEach(() => engine.dispose());
    const tap = (x: number, y: number) => { scene.pointerX = x; scene.pointerY = y; };

    test("箱の中心をタップすると、ずれは 0", () => {
        tap(200, 400);
        expect(tapMissPx(scene, CHEST_TARGET, 0, 10)).toBeCloseTo(0);
    });

    test("遠い箱でも、中心から 28px までは当たる", () => {
        tap(227, 400);
        expect(tapMissPx(scene, CHEST_TARGET, 0, 100)).toBeCloseTo(27);
        tap(229, 400);
        expect(tapMissPx(scene, CHEST_TARGET, 0, 100)).toBeNull();
    });

    test("近い箱は、見た目の大きさまで当たる", () => {
        tap(300, 400);
        expect(tapMissPx(scene, CHEST_TARGET, 0, 3)).toBeCloseTo(100);
        expect(tapMissPx(scene, CHEST_TARGET, 0, 10)).toBeNull();
    });

    test("カメラの後ろの箱には当たらない", () => {
        tap(200, 400);
        expect(tapMissPx(scene, CHEST_TARGET, 0, -10)).toBeNull();
    });
});

test("行き先は、来た側の隣のマス。もう隣にいれば動かない", () => {
    const chest = { x: 7.5, z: -22.5 };
    expect(besideChest(chest, { x: 7.5, z: 0.5 })).toEqual({ x: 7.5, z: -21.5 });
    expect(besideChest(chest, { x: 27.5, z: -2.5 })).toEqual({ x: 8.5, z: -21.5 });
    expect(besideChest(chest, { x: 7.5, z: -21.6 })).toEqual({ x: 7.5, z: -21.6 });
});

test("魔法の届く所までは、相手の手前で止まるように歩く。もう届くなら動かない", () => {
    expect(approach({ x: 0, z: 0 }, { x: 20, z: 0 }, 7)).toEqual({ x: 7, z: 0 });
    expect(approach({ x: 0, z: 0 }, { x: 3, z: 4 }, 7)).toEqual({ x: 3, z: 4 });
});
