import { NullEngine, PointerEventTypes, PointerInfo, Scene, type IMouseEvent } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MouseOver } from "../src/MouseOver";

describe("MouseOver", () => {
    let engine: NullEngine;
    let scene: Scene;
    let browserWindow: EventTarget;
    let mouse: MouseOver;
    const onLeave = vi.fn();
    beforeEach(() => {
        vi.resetAllMocks();
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.pointerX = 100;
        scene.pointerY = 100;
        browserWindow = new EventTarget();
        vi.stubGlobal("window", browserWindow);
        mouse = new MouseOver(scene, onLeave);
        vi.unstubAllGlobals();
    });
    afterEach(() => engine.dispose());

    const press = (type: string, buttons: number) => browserWindow.dispatchEvent(Object.assign(new Event(type), { buttons }));

    test("同じ相手の上で 400ms 止まると true になる", () => {
        expect(mouse.restsOn("木", 1000)).toBe(false);
        expect(mouse.restsOn("木", 1399)).toBe(false);
        expect(mouse.restsOn("木", 1400)).toBe(true);
    });

    test("動かすと待ち直す。4px までの手の震えは、止まっているとみなす", () => {
        mouse.restsOn("木", 1000);
        scene.pointerX = 104;
        expect(mouse.restsOn("木", 1400)).toBe(true);
        mouse.restsOn(null, 1500);
        mouse.restsOn("木", 2000);
        scene.pointerX = 109;
        expect(mouse.restsOn("木", 2400)).toBe(false);
        expect(mouse.restsOn("木", 2800)).toBe(true);
    });

    test("ゆっくり動かし続けている間は、止まったとみなさない", () => {
        for (let now = 1000; now < 3000; now += 80) {
            scene.pointerX += 2;
            expect(mouse.restsOn("木", now)).toBe(false);
        }
    });

    test("一度 true になれば、同じ相手の上で動かしても true のまま。外れて戻ると待ち直す", () => {
        mouse.restsOn("木", 1000);
        mouse.restsOn("木", 1400);
        scene.pointerX = 150;
        expect(mouse.restsOn("木", 1480)).toBe(true);
        expect(mouse.restsOn(null, 1560)).toBe(false);
        expect(mouse.restsOn("木", 1640)).toBe(false);
    });

    test("マウスを止めたまま相手が入れ替わると、待ち直す", () => {
        mouse.restsOn("木", 1000);
        expect(mouse.restsOn("井戸", 1400)).toBe(false);
        expect(mouse.restsOn("井戸", 1800)).toBe(true);
        expect(mouse.restsOn("木", 1880)).toBe(false);
    });

    test("ボタンを押している間は false。離すと待ち直す", () => {
        mouse.restsOn("木", 1000);
        expect(mouse.restsOn("木", 1400)).toBe(true);
        press("pointerdown", 2);
        expect(mouse.restsOn("木", 1480)).toBe(false);
        expect(mouse.restsOn("木", 2480)).toBe(false);
        press("pointerup", 0);
        expect(mouse.restsOn("木", 2560)).toBe(false);
        expect(mouse.restsOn("木", 2960)).toBe(true);
    });

    test("離したことを見逃しても、次に動かせば元に戻る", () => {
        press("pointerdown", 1);
        press("pointermove", 0);
        mouse.restsOn("木", 1000);
        expect(mouse.restsOn("木", 1400)).toBe(true);
    });

    test("画面の外へ出ると知らせ、戻ると待ち直す", () => {
        scene.onPointerObservable.notifyObservers(
            new PointerInfo(PointerEventTypes.POINTERMOVE, { pointerType: "mouse" } as unknown as IMouseEvent, null), PointerEventTypes.POINTERMOVE,
        );
        expect(mouse.isOver).toBe(true);
        mouse.restsOn("木", 1000);
        mouse.restsOn("木", 1400);
        engine.onCanvasPointerOutObservable.notifyObservers({} as PointerEvent);
        expect(mouse.isOver).toBe(false);
        expect(onLeave).toHaveBeenCalledTimes(1);
        expect(mouse.restsOn("木", 1480)).toBe(false);
    });
});
