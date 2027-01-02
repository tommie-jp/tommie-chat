import { FreeCamera, NullEngine, PointerEventTypes, PointerInfo, Scene, Vector3, type IMouseEvent, type TransformNode } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AvatarHover } from "../src/AvatarHover";
import { SELF_AVATAR_ID } from "../src/AvatarStand";

interface Person { x: number; z: number; text: string }

describe("AvatarHover", () => {
    let engine: NullEngine;
    let scene: Scene;
    let anchor: TransformNode;
    let hover: AvatarHover;
    /** 向こうを隠す物までの距離 */
    let sight: number;
    let people: Record<string, Person>;
    /** 別の仕組みで表示する NPC */
    const npcs = {
        ids: ["npc"],
        bodyOf: () => ({ center: new Vector3(-3, 1, 10), width: 1, height: 2 }),
        nameTagOf: () => ({ text: "NPC", y: 2 }),
    };
    const label = { show: vi.fn(), hide: vi.fn(), screenTop: null };
    beforeEach(() => {
        vi.resetAllMocks();
        sight = Infinity;
        vi.useFakeTimers({ toFake: ["performance"] });
        engine = new NullEngine({ renderWidth: 400, renderHeight: 400, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 1, 0), scene).setTarget(new Vector3(0, 1, 10));
        people = { taro: { x: 0, z: 10, text: "太郎" } };
        const avatars = {
            get ids() { return Object.keys(people); },
            bodyOf: (id: string) => people[id] ? { center: new Vector3(people[id].x, 1, people[id].z), width: 1, height: 2 } : null,
            nameTagOf: (id: string) => people[id] ? { text: people[id].text, y: 2 } : null,
        };
        hover = new AvatarHover(scene, [avatars, npcs], () => sight, (node) => { anchor = node; return label; });
        scene.render(); // カメラの行列を作る
    });
    afterEach(() => { vi.useRealTimers(); engine.dispose(); });

    const wait = (ms = 600) => {
        for (let t = 0; t < ms; t += 100) { vi.advanceTimersByTime(100); scene.render(); }
    };
    const move = (x: number, pointerType = "mouse", ms?: number) => {
        scene.pointerX = x;
        scene.pointerY = 200;
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERMOVE, { pointerType } as unknown as IMouseEvent, null), PointerEventTypes.POINTERMOVE,
        );
        wait(ms);
    };

    /** 指を置いたままにする */
    const hold = (x: number, ms?: number) => {
        scene.pointerX = x;
        scene.pointerY = 200;
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERDOWN, { pointerType: "touch", pointerId: 1, isPrimary: true } as unknown as IMouseEvent, null),
            PointerEventTypes.POINTERDOWN,
        );
        wait(ms);
    };

    test("マウスを載せると名前を 1 度だけ描き、外すと消す", () => {
        move(200);
        move(201);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(label.show).toHaveBeenCalledWith("太郎", "blue", true);
        expect(hover.isOverName).toBe(true);
        move(20);
        expect(label.hide).toHaveBeenCalledTimes(1);
        expect(hover.isOverName).toBe(false);
    });

    test("載せてすぐは名前も ID も出さないが、後ろの物の名前を抑えられるよう、人の上にいることは返す", () => {
        move(200, "mouse", 300);
        expect(label.show).not.toHaveBeenCalled();
        expect(hover.hoveredId).toBeNull();
        expect(hover.isOverName).toBe(true);
        wait(300);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(hover.hoveredId).toBe("taro");
    });

    test("人の上を動かし続けている間は出さない", () => {
        for (let i = 0; i < 10; i++) move(i % 2 ? 195 : 205, "mouse", 100);
        expect(label.show).not.toHaveBeenCalled();
    });

    test("重なっているときは、手前の人の名前を出す", () => {
        people = { far: { x: 0, z: 20, text: "奥" }, near: { x: 0, z: 5, text: "手前" } };
        move(200);
        expect(label.show).toHaveBeenLastCalledWith("手前", "blue", true);
    });

    test("まったく同じ所に重なっているときは、自分の名前を出す", () => {
        const here = { x: 0, z: 10 };
        people = { a: { ...here, text: "A" }, [SELF_AVATAR_ID]: { ...here, text: "自分" }, b: { ...here, text: "B" } };
        move(200);
        expect(label.show).toHaveBeenLastCalledWith("自分", "red", true);
    });

    test("自分は赤、ほかの人は青の札にする。同じ名前でも、移ると色が変わる", () => {
        people = { [SELF_AVATAR_ID]: { x: 0, z: 10, text: "太郎" }, other: { x: 2, z: 10, text: "太郎" } };
        move(200);
        expect(label.show).toHaveBeenLastCalledWith("太郎", "red", true);
        const pxPerUnit = 200 / (10 * Math.tan(0.8 / 2));
        move(200 + 2 * pxPerUnit);
        expect(label.show).toHaveBeenLastCalledWith("太郎", "blue", true);
    });

    test("物の裏に隠れている人の名前は出さない。物より手前の人の名前は出す", () => {
        sight = 9;
        move(200);
        expect(label.show).not.toHaveBeenCalled();
        sight = 11;
        move(200);
        expect(label.show).toHaveBeenLastCalledWith("太郎", "blue", true);
    });

    test("見えていた人が物の裏に入ると消す", () => {
        move(200);
        sight = 9;
        move(200);
        expect(label.hide).toHaveBeenCalledTimes(1);
    });

    test("相手が歩くと札も付いていき、名前が変わると描き直す", () => {
        move(200);
        people = { taro: { x: 0.1, z: 10, text: "次郎" } };
        scene.render();
        expect(anchor.position.x).toBeCloseTo(0.1);
        expect(label.show).toHaveBeenLastCalledWith("次郎", "blue", true);
    });

    test("別の仕組みで表示する NPC の名前も出す", () => {
        move(200 - 3 * 200 / (10 * Math.tan(0.8 / 2)));
        expect(label.show).toHaveBeenLastCalledWith("NPC", "blue", true);
    });

    test("相手がいなくなると消す", () => {
        move(200);
        people = {};
        scene.render();
        expect(label.hide).toHaveBeenCalledTimes(1);
    });

    test("マウスが画面の外へ出ると消す", () => {
        move(200);
        engine.onCanvasPointerOutObservable.notifyObservers({} as PointerEvent);
        expect(label.hide).toHaveBeenCalledTimes(1);
    });

    test("指のタップでは出さない", () => {
        move(200, "touch");
        hold(200, 300);
        expect(label.show).not.toHaveBeenCalled();
        expect(hover.isLabelShown).toBe(false);
    });

    test("指の長押しで名前を出す。次に触れると、すぐに消す", () => {
        hold(200);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(label.show).toHaveBeenCalledWith("太郎", "blue", true);
        expect(hover.isLabelShown).toBe(true);
        hold(20, 0);
        expect(label.hide).toHaveBeenCalledTimes(1);
        expect(hover.isLabelShown).toBe(false);
        expect(hover.hoveredId).toBeNull();
    });

    test("名前のない相手は、長押ししても札を出していない", () => {
        people = { taro: { x: 0, z: 10, text: "" } };
        hold(200);
        expect(hover.hoveredId).toBe("taro");
        expect(hover.isLabelShown).toBe(false);
    });
});
