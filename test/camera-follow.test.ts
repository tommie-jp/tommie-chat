import { ArcRotateCamera, Matrix, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AVATAR_SCREEN_Y, CAMERA_FOV, INITIAL_CAMERA_BETA, targetLift } from "../src/CameraFollow";

describe("カメラの狙う高さ", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 1600, renderHeight: 900, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
    });
    afterEach(() => { engine.dispose(); });

    /** アバターの足元が、画面の上から何割の所に映るか */
    const feetY = (beta: number, radius: number): number => {
        const feet = new Vector3(3, 0, -5);
        const camera = new ArcRotateCamera("camera", Math.PI / 2, beta, radius, feet.add(new Vector3(0, targetLift(radius), 0)), scene);
        camera.fov = CAMERA_FOV;
        const viewport = camera.viewport.toGlobal(1600, 900);
        return Vector3.Project(feet, Matrix.Identity(), camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true)), viewport).y / 900;
    };

    test.each([2, 10, 60])("初めの傾きでは、どのズーム (距離 %d) でも、足元が上から 60% の所に映る", (radius) => {
        expect(AVATAR_SCREEN_Y).toBe(0.6);
        expect(feetY(INITIAL_CAMERA_BETA, radius)).toBeCloseTo(AVATAR_SCREEN_Y, 3);
    });

    test("真上から見下ろすと、画面のまん中に映る", () => {
        expect(feetY(0.001, 50)).toBeCloseTo(0.5, 2);
    });
});
