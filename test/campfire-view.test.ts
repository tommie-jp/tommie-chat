import { FreeCamera, NullEngine, Scene, Vector3, type Mesh } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CampfireView } from "../src/CampfireView";
import type { SceneryItem } from "../src/ScenerySystem";

const fire: SceneryItem = { kind: "campfire", x: -6, z: -7, rot: 0, scale: 2, color: "#ff8a2a" };

describe("CampfireView", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["performance"] });
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.useRealTimers(); engine.dispose(); });

    const wood = { set: vi.fn() };
    const flame = () => scene.getMeshByName("campfireFlame") as Mesh;
    const matrices = () => [...flame()._thinInstanceDataStorage.matrixData!];

    test("薪と石に加えて、火の数だけ炎を出す。描画は 1 回で済ませる", () => {
        const view = new CampfireView(scene, wood);
        view.set([fire, { ...fire, x: 5 }]);
        expect(wood.set).toHaveBeenLastCalledWith([fire, { ...fire, x: 5 }]);
        expect(scene.meshes).toHaveLength(1);
        expect(flame().thinInstanceCount % 2).toBe(0);
        for (const at of flame().thinInstanceGetWorldMatrices().slice(0, flame().thinInstanceCount / 2)) {
            expect(Vector3.Distance(at.getTranslation(), new Vector3(-6, 0, -7))).toBeLessThan(1);
        }
        expect(flame().isPickable).toBe(false);
    });

    test("炎は時間でゆれるが、根元の場所は動かない", () => {
        new CampfireView(scene, wood).set([fire]);
        scene.render();
        const before = matrices();
        vi.advanceTimersByTime(130);
        scene.render();
        const after = matrices();
        expect(after).not.toEqual(before);
        expect(after.slice(12, 15)).toEqual(before.slice(12, 15));
    });

    test("火がなくなったら炎を消し、計算も止める", () => {
        const view = new CampfireView(scene, wood);
        view.set([]);
        expect(scene.meshes).toHaveLength(0); // 火がない部屋では何も作らない
        view.set([fire]);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(true);
        view.set([]);
        expect(flame().isEnabled()).toBe(false);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
        view.set([fire]);
        expect(flame().isEnabled()).toBe(true);
    });
});
