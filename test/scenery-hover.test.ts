import { FreeCamera, NullEngine, PointerEventTypes, PointerInfo, Scene, Vector3, type IMouseEvent, type TransformNode } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SceneryHover } from "../src/SceneryHover";
import type { SceneryHit } from "../src/SceneryPick";
import type { SceneryItem } from "../src/ScenerySystem";

const tree: SceneryItem = { kind: "tree", x: 3, z: -8, rot: 0, scale: 1, color: "#ffffff" };
const hitOf = (item: SceneryItem, more: Partial<SceneryHit> = {}): SceneryHit => ({ item, distance: 5, isExact: true, height: 1, ...more });

describe("SceneryHover", () => {
    let engine: NullEngine;
    let scene: Scene;
    let anchor: TransformNode;
    let hover: SceneryHover;
    const label = { show: vi.fn(), hide: vi.fn(), screenTop: null };
    const pick = vi.fn<() => SceneryHit | null>();
    beforeEach(() => {
        vi.resetAllMocks();
        vi.useFakeTimers({ toFake: ["performance"] });
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
        hover = new SceneryHover(scene, { pick }, (node) => { anchor = node; return label; }, (item) => `<${item.kind}>`);
    });
    afterEach(() => { vi.useRealTimers(); engine.dispose(); });

    const wait = (ms = 600) => {
        for (let t = 0; t < ms; t += 100) { vi.advanceTimersByTime(100); scene.render(); }
    };
    const move = (pointerType = "mouse", ms?: number) => {
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERMOVE, { pointerType } as unknown as IMouseEvent, null), PointerEventTypes.POINTERMOVE,
        );
        wait(ms);
    };

    /** 指を置いたままにする */
    const hold = (ms?: number) => {
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERDOWN, { pointerType: "touch", pointerId: 1, isPrimary: true } as unknown as IMouseEvent, null),
            PointerEventTypes.POINTERDOWN,
        );
        wait(ms);
    };

    test("マウスを載せると名前を 1 度だけ描き、外すと消す", () => {
        pick.mockReturnValue(hitOf(tree));
        move();
        move();
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(label.show.mock.lastCall!.slice(0, 2)).toEqual(["<tree>", "blue"]);
        expect([anchor.position.x, anchor.position.z]).toEqual([3, -8]);
        pick.mockReturnValue(null);
        move();
        expect(label.hide).toHaveBeenCalledTimes(1);
    });

    test("載せてすぐは、名前も、載っている物も出さない", () => {
        pick.mockReturnValue(hitOf(tree));
        move("mouse", 300);
        expect(label.show).not.toHaveBeenCalled();
        expect(hover.hoveredItem).toBeNull();
        wait(300);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(hover.hoveredItem).toBe(tree);
    });

    test("マウスを止めたまま歩いて、物が次々に入れ替わる間は出さない", () => {
        pick.mockReturnValue(null);
        move();
        for (let i = 0; i < 5; i++) {
            pick.mockReturnValue(hitOf({ ...tree, x: i }));
            wait(300);
        }
        expect(label.show).not.toHaveBeenCalled();
    });

    test("札は高い物ほど高く出すが、高すぎて画面から切れないようにする", () => {
        const heightFor = (height: number) => { pick.mockReturnValue(hitOf({ ...tree }, { height })); move(); return anchor.position.y; };
        const [flower, well, tall, taller] = [heightFor(0.5), heightFor(1.5), heightFor(4), heightFor(9)];
        expect(well).toBeCloseTo(flower + 1);
        expect(tall).toBeGreaterThan(well);
        expect(taller).toBe(tall);
    });

    test("読んでいる看板には札を出さないが、載っている物としては返す。外すと返さない", () => {
        pick.mockReturnValue(hitOf(tree, { isLabeled: true }));
        move();
        expect(label.show).not.toHaveBeenCalled();
        expect(hover.hoveredItem).toBe(tree);
        pick.mockReturnValue(null);
        move();
        expect(hover.hoveredItem).toBeNull();
    });

    test("マウスを止めたまま歩いて、物が外れても消す", () => {
        pick.mockReturnValue(hitOf(tree));
        move();
        pick.mockReturnValue(null);
        wait();
        expect(label.hide).toHaveBeenCalledTimes(1);
    });

    test("マウスが画面の外へ出たら消し、調べるのもやめる", () => {
        pick.mockReturnValue(hitOf(tree));
        move();
        engine.onCanvasPointerOutObservable.notifyObservers({} as PointerEvent);
        expect(label.hide).toHaveBeenCalledTimes(1);
        pick.mockClear();
        wait();
        expect(pick).not.toHaveBeenCalled();
    });

    test("指を動かすだけでは出さない", () => {
        pick.mockReturnValue(hitOf(tree));
        move("touch");
        expect(pick).not.toHaveBeenCalled();
        expect(label.show).not.toHaveBeenCalled();
    });

    test("指の長押しで名前を出す。次に触れると、すぐに消す", () => {
        pick.mockReturnValue(hitOf(tree));
        hold(300);
        expect(hover.isLabelShown).toBe(false);
        wait(300);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(hover.isLabelShown).toBe(true);
        hold(0);
        expect(label.hide).toHaveBeenCalledTimes(1);
        expect(hover.isLabelShown).toBe(false);
        expect(hover.hoveredItem).toBeNull();
    });

    test("もう札を出している掲示板は、長押ししても札を出していない", () => {
        pick.mockReturnValue(hitOf(tree, { isLabeled: true }));
        hold();
        expect(hover.hoveredItem).toBe(tree);
        expect(hover.isLabelShown).toBe(false);
    });

    test("もう札を出している看板や見本には、重ねて出さない", () => {
        pick.mockReturnValue(hitOf(tree, { isLabeled: true }));
        move();
        expect(label.show).not.toHaveBeenCalled();
        pick.mockReturnValue(hitOf(tree));
        move();
        pick.mockReturnValue(hitOf(tree, { isLabeled: true })); // 歩いて近づいた
        move();
        expect(label.hide).toHaveBeenCalledTimes(1);
    });
});
