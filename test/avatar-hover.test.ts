import { FreeCamera, NullEngine, PointerEventTypes, PointerInfo, Scene, Vector3, type IMouseEvent, type TransformNode } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AvatarHover } from "../src/AvatarHover";

interface Person { x: number; z: number; text: string }

describe("AvatarHover", () => {
    let engine: NullEngine;
    let scene: Scene;
    let anchor: TransformNode;
    let hover: AvatarHover;
    let people: Record<string, Person>;
    const label = { show: vi.fn(), hide: vi.fn() };
    beforeEach(() => {
        vi.resetAllMocks();
        vi.useFakeTimers({ toFake: ["performance"] });
        engine = new NullEngine({ renderWidth: 400, renderHeight: 400, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 1, 0), scene).setTarget(new Vector3(0, 1, 10));
        people = { taro: { x: 0, z: 10, text: "太郎" } };
        const avatars = {
            bodyOf: (id: string) => people[id] ? { center: new Vector3(people[id].x, 1, people[id].z), width: 1, height: 2 } : null,
            nameTagOf: (id: string) => people[id] ? { text: people[id].text, y: 2 } : null,
        };
        hover = new AvatarHover(scene, avatars, () => Object.keys(people), (node) => { anchor = node; return label; });
        scene.render(); // カメラの行列を作る
    });
    afterEach(() => { vi.useRealTimers(); engine.dispose(); });

    const wait = () => { vi.advanceTimersByTime(200); scene.render(); };
    const move = (x: number, pointerType = "mouse") => {
        scene.pointerX = x;
        scene.pointerY = 200;
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERMOVE, { pointerType } as unknown as IMouseEvent, null), PointerEventTypes.POINTERMOVE,
        );
        wait();
    };

    test("マウスを載せると名前を 1 度だけ描き、外すと消す", () => {
        move(200);
        move(201);
        expect(label.show).toHaveBeenCalledTimes(1);
        expect(label.show).toHaveBeenCalledWith("太郎", "blue", true);
        expect(hover.isShowing).toBe(true);
        move(20);
        expect(label.hide).toHaveBeenCalledTimes(1);
        expect(hover.isShowing).toBe(false);
    });

    test("重なっているときは、手前の人の名前を出す", () => {
        people = { far: { x: 0, z: 20, text: "奥" }, near: { x: 0, z: 5, text: "手前" } };
        move(200);
        expect(label.show).toHaveBeenLastCalledWith("手前", "blue", true);
    });

    test("相手が歩くと札も付いていき、名前が変わると描き直す", () => {
        move(200);
        people = { taro: { x: 0.1, z: 10, text: "次郎" } };
        scene.render();
        expect(anchor.position.x).toBeCloseTo(0.1);
        expect(label.show).toHaveBeenLastCalledWith("次郎", "blue", true);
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
        expect(label.show).not.toHaveBeenCalled();
    });
});
