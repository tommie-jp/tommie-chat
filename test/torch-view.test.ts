import { FreeCamera, NullEngine, Ray, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SceneryItem } from "../src/ScenerySystem";
import { TorchView } from "../src/TorchView";

const torch: SceneryItem = { kind: "item", model: "torch", x: 10, z: -28, rot: 0, scale: 2, color: "#ffffff" };
const sword: SceneryItem = { ...torch, model: "sword", x: 0 };

describe("TorchView", () => {
    let engine: NullEngine;
    let scene: Scene;
    const models = { set: vi.fn(), pick: vi.fn() };
    beforeEach(() => {
        vi.resetAllMocks();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { engine.dispose(); });

    const flames = () => scene.meshes.filter((mesh) => mesh.name === "campfireFlame");

    test("アイテムはすべてそのまま出し、たいまつにだけ炎を足す", () => {
        new TorchView(scene, models).set([sword, torch, { ...torch, x: 20 }]);
        expect(models.set).toHaveBeenLastCalledWith([sword, torch, { ...torch, x: 20 }]);
        expect(flames().map((mesh) => Math.round(mesh.getBoundingInfo().boundingBox.centerWorld.x))).toEqual([10, 20]);
    });

    test("炎は火皿の高さから上がる", () => {
        new TorchView(scene, models).set([torch]);
        const { minimumWorld, maximumWorld } = flames()[0].getBoundingInfo().boundingBox;
        expect(minimumWorld.y).toBeCloseTo(0.51 * torch.scale, 1);
        expect(maximumWorld.y).toBeGreaterThan(0.9 * torch.scale); // 火皿の縁 (0.87) より上
    });

    test("向きを変えると、炎も傾いた柄の先へ付いていく", () => {
        const centerOf = (rot: number) => {
            new TorchView(scene, models).set([{ ...torch, rot }]);
            return flames().at(-1)!.getBoundingInfo().boundingBox.centerWorld;
        };
        expect(centerOf(0).x - centerOf(Math.PI).x).toBeCloseTo(-0.027 * 2 * torch.scale, 2);
    });

    test("炎はゆれ、たいまつがなくなると消えて計算も止まる", () => {
        vi.useFakeTimers({ toFake: ["performance"] });
        const view = new TorchView(scene, models);
        view.set([torch]);
        const shape = () => Array.from(flames()[0].getVerticesData("position")!);
        scene.render();
        const before = shape();
        vi.advanceTimersByTime(300);
        scene.render();
        expect(shape()).not.toEqual(before);
        view.set([sword]);
        expect(flames()).toHaveLength(0);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
        vi.useRealTimers();
    });

    test("たいまつの札は炎の上に出し、ほかの物の札はそのまま", () => {
        const view = new TorchView(scene, models);
        const ray = new Ray(Vector3.Zero(), Vector3.Forward());
        models.pick.mockReturnValue({ item: torch, distance: 1, isExact: true, height: 1.7 });
        expect(view.pick(ray)!.height).toBeGreaterThan(2);
        models.pick.mockReturnValue({ item: sword, distance: 1, isExact: true, height: 1.7 });
        expect(view.pick(ray)!.height).toBe(1.7);
        models.pick.mockReturnValue(null);
        expect(view.pick(ray)).toBeNull();
    });
});
