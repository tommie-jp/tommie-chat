import { readFileSync } from "node:fs";
import { NullEngine, Scene, StandardMaterial, TransformNode, FreeCamera, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TreasureBox } from "../src/TreasureBox";

const mocks = vi.hoisted(() => ({ importMesh: vi.fn() }));
vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    mocks.importMesh.mockImplementation(actual.ImportMeshAsync);
    return { ...actual, ImportMeshAsync: (_url: string, scene: Scene) => mocks.importMesh(modelSource(), scene, { pluginExtension: ".glb" }) };
});
const modelSource = () => new Uint8Array(readFileSync("public/models/treasure/chest_gold.glb"));

describe("TreasureBox", () => {
    let scene: Scene;
    let engine: NullEngine;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); engine.dispose(); });

    const root = () => scene.getTransformNodeByName("treasureBox") as TransformNode;
    const lid = () => scene.getMeshByName("chest_gold_lid");

    test("表示するまで読み込まず、2 回表示しても読み込みは 1 回だけ", async () => {
        mocks.importMesh.mockClear();
        const box = new TreasureBox(scene);
        expect(mocks.importMesh).not.toHaveBeenCalled();
        box.show(17.5, -22.5);
        box.show(1, 2);
        await vi.waitFor(() => expect(lid()?.isDescendantOf(root())).toBe(true));
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
        expect(root().position.asArray()).toEqual([1, 0, 2]);
        expect(lid()?.material).toBeInstanceOf(StandardMaterial);
        expect((lid()?.material as StandardMaterial).diffuseTexture).toBeTruthy();
        expect(scene.meshes.some((m) => m.isPickable)).toBe(false);
    });

    test("ふたを開けると 3 秒後に消え、次に表示するときは閉じている", async () => {
        const box = new TreasureBox(scene);
        box.show(0, 0);
        await vi.waitFor(() => expect(lid()?.isDescendantOf(root())).toBe(true));
        vi.useFakeTimers();
        box.open();
        lid()!.rotation.x = -1.8;
        vi.advanceTimersByTime(2999);
        expect(root().isEnabled()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(root().isEnabled()).toBe(false);
        box.show(0, 0);
        expect(lid()!.rotation.x).toBe(0);
    });

    test("開けた直後に別の部屋の宝を表示したら、前の消すタイマーは働かない", () => {
        vi.useFakeTimers();
        mocks.importMesh.mockReturnValueOnce(new Promise(() => {}));
        const box = new TreasureBox(scene);
        box.show(0, 0);
        box.open();
        box.show(5, 5);
        vi.advanceTimersByTime(5000);
        expect(root().isEnabled()).toBe(true);
    });

    test("モデルを読み込めなければ、警告を出して黄色い立方体で代える", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        const box = new TreasureBox(scene);
        box.show(0, 0);
        await vi.waitFor(() => expect(scene.getMeshByName("treasureBoxFallback")?.parent).toBe(root()));
        expect(warn).toHaveBeenCalledTimes(1);
        box.hide();
        expect(root().isEnabled()).toBe(false);
    });
});
