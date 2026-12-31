import { readFileSync } from "node:fs";
import { NullEngine, Scene, StandardMaterial, TransformNode, FreeCamera, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TreasureBox } from "../src/TreasureBox";

const mocks = vi.hoisted(() => ({ importMesh: vi.fn(), label: { show: vi.fn(), hide: vi.fn() } }));
// 文字を描く canvas が Node にないため、札は呼び出しだけを確かめる
vi.mock("../src/TreasureLabel", () => ({ TreasureLabel: class { show = mocks.label.show; hide = mocks.label.hide; } }));
vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    mocks.importMesh.mockImplementation(actual.ImportMeshAsync);
    return { ...actual, ImportMeshAsync: (_url: string, scene: Scene) => mocks.importMesh(modelSource(), scene, { pluginExtension: ".glb" }) };
});
const modelSource = () => new Uint8Array(readFileSync("public/models/treasure/treasure_chest.glb"));

const texts = { found: () => "見つけた", rest: (sec: number) => `あと ${sec} 秒` };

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
    const lid = () => scene.getMeshByName("chest_lid");
    const coins = () => scene.getMeshByName("chest_coins");
    const loaded = () => vi.waitFor(() => expect(lid()?.isDescendantOf(root())).toBe(true));

    test("表示するまで読み込まず、2 回表示しても読み込みは 1 回だけ", async () => {
        mocks.importMesh.mockClear();
        const box = new TreasureBox(scene, texts);
        expect(mocks.importMesh).not.toHaveBeenCalled();
        box.show(17.5, -22.5, false);
        box.show(1, 2, false);
        await loaded();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
        expect(root().position.asArray()).toEqual([1, 0, 2]);
        expect(lid()?.material).toBeInstanceOf(StandardMaterial);
        expect((lid()?.material as StandardMaterial).diffuseTexture).toBeTruthy();
        expect(scene.meshes.some((m) => m.isPickable)).toBe(false);
    });

    test("開けると札が出る。3 秒後に札と金貨が消え、箱は残る。戻すと金貨が見える", async () => {
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, false);
        await loaded();
        vi.useFakeTimers();
        box.open(true);
        expect(mocks.label.show).toHaveBeenCalledWith("見つけた");
        mocks.label.hide.mockClear();
        vi.advanceTimersByTime(2999);
        expect(mocks.label.hide).not.toHaveBeenCalled();
        expect(coins()!.isEnabled()).toBe(true);
        vi.advanceTimersByTime(1);
        expect(mocks.label.hide).toHaveBeenCalledTimes(1);
        expect(coins()!.isEnabled()).toBe(false);
        expect(lid()!.isEnabled()).toBe(true);
        expect(scene.getMeshByName("chest_body")!.isEnabled()).toBe(true);
        box.refill();
        expect(coins()!.isEnabled()).toBe(true);
    });

    test("ほかの人が開けたときは、札を出さずに同じ動きをする", async () => {
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, false);
        await loaded();
        vi.useFakeTimers();
        mocks.label.show.mockClear();
        box.open(false);
        expect(mocks.label.show).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        expect(coins()!.isEnabled()).toBe(false);
    });

    test("残り時間の札を 3 秒だけ出す。秒は切り上げ、箱は閉じたまま", async () => {
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, false);
        await loaded();
        vi.useFakeTimers();
        box.showRest(44001);
        expect(mocks.label.show).toHaveBeenLastCalledWith("あと 45 秒");
        expect(lid()!.rotation.x).toBe(0);
        mocks.label.hide.mockClear();
        vi.advanceTimersByTime(3000);
        expect(mocks.label.hide).toHaveBeenCalledTimes(1);
        expect(coins()!.isEnabled()).toBe(true);
    });

    test("空で表示すると、ふたが開いて金貨がない。読み込みが後から終わっても同じ", async () => {
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, true);
        await loaded();
        await vi.waitFor(() => expect(coins()!.isEnabled()).toBe(false));
        expect(lid()!.rotation.x).toBeLessThan(-1);
        box.show(0, 0, false);
        expect(coins()!.isEnabled()).toBe(true);
        expect(lid()!.rotation.x).toBe(0);
    });

    test("開けた直後に別の部屋の宝を表示したら、前の金貨を消すタイマーは働かない", async () => {
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, false);
        await loaded();
        vi.useFakeTimers();
        box.open(true);
        box.show(5, 5, false);
        vi.advanceTimersByTime(5000);
        expect(coins()!.isEnabled()).toBe(true);
    });

    test("モデルを読み込めなければ、警告を出して黄色い立方体で代える", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        const box = new TreasureBox(scene, texts);
        box.show(0, 0, false);
        await vi.waitFor(() => expect(scene.getMeshByName("treasureBoxFallback")?.parent).toBe(root()));
        expect(warn).toHaveBeenCalledTimes(1);
        box.hide();
        expect(root().isEnabled()).toBe(false);
    });
});
