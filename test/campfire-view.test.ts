import { FreeCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CampfireView } from "../src/CampfireView";
import type { SceneryItem } from "../src/ScenerySystem";

const fire: SceneryItem = { kind: "campfire", x: -6, z: -7, rot: 0, scale: 2, color: "#ff8a2a" };

describe("CampfireView", () => {
    let engine: NullEngine;
    let scene: Scene;
    const wood = { set: vi.fn() };
    const sound = { setVolume: vi.fn() };
    const player = { x: 0, z: 0 };
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers({ toFake: ["performance"] });
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.useRealTimers(); engine.dispose(); });

    const volumeAt = (x: number, z: number) => {
        Object.assign(player, { x, z });
        vi.advanceTimersByTime(1000);
        scene.render();
        return sound.setVolume.mock.lastCall![0] as number;
    };

    test("薪と石に、炎を足して出す", () => {
        new CampfireView(scene, wood, sound, () => player).set([fire]);
        expect(wood.set).toHaveBeenLastCalledWith([fire]);
        expect(scene.getMeshByName("campfireFlame")?.isEnabled()).toBe(true);
    });

    test("音は近いほど大きく、離れると止まる", () => {
        new CampfireView(scene, wood, sound, () => player).set([fire]);
        const [beside, near, far] = [volumeAt(-6, -6), volumeAt(-6, 0), volumeAt(20, 20)];
        expect(beside).toBe(1);
        expect(near).toBeGreaterThan(0);
        expect(near).toBeLessThan(beside);
        expect(far).toBe(0);
    });

    test("焚き火がいくつあっても、いちばん近い火の音だけを聞かせる", () => {
        new CampfireView(scene, wood, sound, () => player).set([{ ...fire, x: 50 }, fire]);
        expect(volumeAt(-6, -7)).toBe(1);
    });

    test("大きい火の音は、同じ場所でも大きく聞こえる", () => {
        const view = new CampfireView(scene, wood, sound, () => player);
        view.set([fire]);
        const small = volumeAt(-6, 0);
        view.set([{ ...fire, scale: 8 }]);
        expect(volumeAt(-6, 0)).toBeGreaterThan(small * 1.3);
    });

    test("音の大きさは、毎フレームではなく間を置いて変える", () => {
        new CampfireView(scene, wood, sound, () => player).set([fire]);
        volumeAt(0, 0);
        sound.setVolume.mockClear();
        for (let i = 0; i < 5; i++) { vi.advanceTimersByTime(16); scene.render(); }
        expect(sound.setVolume).not.toHaveBeenCalled();
    });

    test("火がなくなったら音を止め、計算も止める", () => {
        const view = new CampfireView(scene, wood, sound, () => player);
        view.set([fire]);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(true);
        view.set([]);
        expect(sound.setVolume).toHaveBeenLastCalledWith(0);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
    });
});
