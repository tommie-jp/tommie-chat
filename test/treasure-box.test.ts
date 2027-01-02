import { readFileSync } from "node:fs";
import { NullEngine, PickingInfo, PointerEventTypes, PointerInfo, Scene, type IMouseEvent, StandardMaterial, TransformNode, FreeCamera, Vector3 } from "@babylonjs/core";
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

/** 向こうを隠す物までの距離 */
const sight = vi.fn<(maxDistance: number) => number>(() => Infinity);
const texts = { name: () => "宝箱", found: (gold: number) => `${gold} 見つけた`, foundByOther: (gold: number) => `${gold} 取られた`, rest: (sec: number) => `あと ${sec} 秒` };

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
        const box = new TreasureBox(scene, texts, false, sight);
        expect(mocks.importMesh).not.toHaveBeenCalled();
        box.show(17.5, -22.5, false, false);
        box.show(1, 2, false, false);
        await loaded();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
        expect(root().position.asArray()).toEqual([1, 0, 2]);
        expect(lid()?.material).toBeInstanceOf(StandardMaterial);
        expect((lid()?.material as StandardMaterial).diffuseTexture).toBeTruthy();
        expect(scene.meshes.some((m) => m.isPickable)).toBe(false);
    });

    test("開けると札が出る。3 秒後に札と金貨が消え、箱は残る。戻すと金貨が見える", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        box.open({ amount: 70, isMine: true });
        expect(mocks.label.show).toHaveBeenLastCalledWith("70 見つけた", "blue", false);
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

    test("ほかの人が開けたときは、額を別の色の札で出す。額が分からなければ札なし。動きは同じ", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        box.open({ amount: 30, isMine: false });
        expect(mocks.label.show).toHaveBeenLastCalledWith("30 取られた", "green", false);
        vi.advanceTimersByTime(3000);
        expect(coins()!.isEnabled()).toBe(false);
        box.refill();
        mocks.label.show.mockClear();
        box.open(null);
        expect(mocks.label.show).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        expect(coins()!.isEnabled()).toBe(false);
    });

    test("残り時間の札を 3 秒だけ出す。秒は切り上げ、箱は閉じたまま", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        box.showRest(44001);
        expect(mocks.label.show).toHaveBeenLastCalledWith("あと 45 秒", "blue", false);
        expect(lid()!.rotation.x).toBe(0);
        mocks.label.hide.mockClear();
        vi.advanceTimersByTime(3000);
        expect(mocks.label.hide).toHaveBeenCalledTimes(1);
        expect(coins()!.isEnabled()).toBe(true);
    });

    test("空で表示すると、ふたが開いて金貨がない。読み込みが後から終わっても同じ", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, true, false);
        await loaded();
        await vi.waitFor(() => expect(coins()!.isEnabled()).toBe(false));
        expect(lid()!.rotation.x).toBeLessThan(-1);
        box.show(0, 0, false, false);
        expect(coins()!.isEnabled()).toBe(true);
        expect(lid()!.rotation.x).toBe(0);
    });

    test("開けた直後に別の部屋の宝を表示したら、前の金貨を消すタイマーは働かない", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        box.open({ amount: 70, isMine: true });
        box.show(5, 5, false, false);
        vi.advanceTimersByTime(5000);
        expect(coins()!.isEnabled()).toBe(true);
    });

    /** 箱の上 (isOver) か外へ、マウスを動かして止める。先に vi.useFakeTimers を呼んでおく */
    const movePointer = (isOver: boolean, pointerType = "mouse", ms = 600) => {
        vi.spyOn(scene, "pick").mockImplementation((_x, _y, filter) => {
            const pick = new PickingInfo();
            pick.hit = isOver && scene.meshes.some((m) => filter!(m, 0));
            return pick;
        });
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERMOVE, { pointerType } as unknown as IMouseEvent, null), PointerEventTypes.POINTERMOVE,
        );
        wait(ms);
    };
    const wait = (ms: number) => {
        for (let t = 0; t < ms; t += 100) { vi.advanceTimersByTime(100); scene.render(); }
    };

    test("マウスを載せている間だけ、名前を出す", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        mocks.label.show.mockClear();
        movePointer(true, "mouse", 300);
        expect(mocks.label.show).not.toHaveBeenCalled();
        expect(box.isHovered).toBe(false);
        wait(300); // 動かさなくても、時間がたてば出る
        expect(box.isHovered).toBe(true);
        movePointer(true);
        expect(mocks.label.show.mock.calls).toEqual([["宝箱", "blue", true]]);
        mocks.label.hide.mockClear();
        movePointer(false);
        expect(mocks.label.hide).toHaveBeenCalledTimes(1);
    });

    test("物の裏に隠れている箱は、マウスを載せても名前を出さない", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        mocks.label.show.mockClear();
        sight.mockReturnValue(-1); // 箱 (モックでは距離 0) より手前
        movePointer(true);
        expect(mocks.label.show).not.toHaveBeenCalled();
        sight.mockReturnValue(Infinity);
        movePointer(true);
        expect(mocks.label.show).toHaveBeenCalledTimes(1);
    });

    test("名前を出しているときに取ると、額の札に替わり、3 秒後に名前へ戻る", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await loaded();
        vi.useFakeTimers();
        movePointer(true);
        box.open({ amount: 70, isMine: true });
        expect(mocks.label.show).toHaveBeenLastCalledWith("70 見つけた", "blue", false);
        vi.advanceTimersByTime(3000);
        expect(mocks.label.show).toHaveBeenLastCalledWith("宝箱", "blue", true);
    });

    test("近づいて名前を出すのは、マウスのない端末だけ", () => {
        mocks.label.show.mockClear();
        const pc = new TreasureBox(scene, texts, false, sight);
        pc.show(0, 0, false, false);
        pc.setNear(true);
        expect(mocks.label.show).not.toHaveBeenCalled();
        const phone = new TreasureBox(scene, texts, true, sight);
        phone.show(0, 0, false, false);
        phone.setNear(true);
        expect(mocks.label.show.mock.calls).toEqual([["宝箱", "blue", true]]);
        mocks.label.hide.mockClear();
        phone.setNear(false);
        expect(mocks.label.hide).toHaveBeenCalled();
    });

    test("タップすると名前を 3 秒だけ出す。続けてタップすると延びる", () => {
        const box = new TreasureBox(scene, texts, true, sight);
        box.show(0, 0, false, false);
        vi.useFakeTimers();
        mocks.label.hide.mockClear();
        box.showName();
        expect(mocks.label.show).toHaveBeenLastCalledWith("宝箱", "blue", true);
        vi.advanceTimersByTime(2000);
        box.showName();
        vi.advanceTimersByTime(2999);
        expect(mocks.label.hide).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(mocks.label.hide).toHaveBeenCalledTimes(1);
    });

    test("赤い箱にしても金貨の色は変えない。次に普通の箱を出すと元の色に戻る", async () => {
        const box = new TreasureBox(scene, texts, false, sight);
        const tint = (mesh: ReturnType<typeof lid>) => (mesh!.material as StandardMaterial).diffuseColor.asArray();
        box.show(0, 0, false, true);
        await loaded();
        await vi.waitFor(() => expect(tint(lid())[1]).toBeLessThan(0.5));
        expect(tint(coins())).toEqual([1, 1, 1]);
        box.show(0, 0, false, false);
        expect(tint(lid())).toEqual([1, 1, 1]);
    });

    test("モデルを読み込めなければ、警告を出して黄色い立方体で代える", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        const box = new TreasureBox(scene, texts, false, sight);
        box.show(0, 0, false, false);
        await vi.waitFor(() => expect(scene.getMeshByName("treasureBoxFallback")?.parent).toBe(root()));
        expect(warn).toHaveBeenCalledTimes(1);
        box.hide();
        expect(root().isEnabled()).toBe(false);
    });
});
