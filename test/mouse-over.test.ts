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

    const press = (type: string, buttons: number) => browserWindow.dispatchEvent(Object.assign(new Event(type), { buttons, pointerType: "mouse" }));
    /** 指を置く。isPrimary が false なら 2 本目の指 */
    const touch = (isPrimary = true, pointerId = 1) => scene.onPointerObservable.notifyObservers(
        new PointerInfo(PointerEventTypes.POINTERDOWN, { pointerType: "touch", pointerId, isPrimary } as unknown as IMouseEvent, null), PointerEventTypes.POINTERDOWN,
    );
    const lift = (type = "pointerup", pointerId = 1) =>
        browserWindow.dispatchEvent(Object.assign(new Event(type), { buttons: 0, pointerType: "touch", pointerId }));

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

    describe("指の長押し", () => {
        /** 使う側と同じく、画面の上にないときは、相手を渡さない */
        const rests = (target: unknown, now: number) => mouse.restsOn(mouse.isOver ? target : null, now);

        test("押したまま 400ms 止めると true になる。押している間は、画面の上にあるものとして扱う", () => {
            expect(mouse.isOver).toBe(false);
            touch();
            expect(mouse.isOver).toBe(true);
            expect(rests("木", 1000)).toBe(false);
            expect(rests("木", 1399)).toBe(false);
            expect(rests("木", 1400)).toBe(true);
        });

        test("10px までの指の震えは、止まっているとみなす", () => {
            touch();
            rests("木", 1000);
            scene.pointerX = 108;
            scene.pointerY = 106;
            expect(rests("木", 1400)).toBe(true);
        });

        test("止まる前に 10px より動かすと、カメラを回すドラッグとして、離すまで false", () => {
            touch();
            rests("木", 1000);
            scene.pointerX = 111;
            expect(rests("木", 1080)).toBe(false);
            expect(mouse.isOver).toBe(false);
            scene.pointerX = 100;
            expect(rests("木", 2000)).toBe(false);
        });

        test("止まる前に離すと、ただのタップ", () => {
            touch();
            rests("木", 1000);
            lift();
            expect(mouse.isOver).toBe(false);
            expect(rests("木", 1400)).toBe(false);
        });

        test("離した後も 2 秒は true のままで、その後 false になる", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            lift();
            expect(mouse.isOver).toBe(true);
            expect(rests("木", 1480)).toBe(true);
            expect(rests("木", 3479)).toBe(true);
            expect(rests("木", 3480)).toBe(false);
            expect(mouse.isOver).toBe(false);
            expect(rests("木", 4000)).toBe(false);
        });

        test("指を離したときに「画面の外へ出た」と知らされても、残す", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            lift();
            engine.onCanvasPointerOutObservable.notifyObservers({} as PointerEvent);
            expect(onLeave).toHaveBeenCalledTimes(1); // 触れたときだけ
            expect(rests("木", 1480)).toBe(true);
        });

        test("pointercancel でも、離したものとして扱う", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            lift("pointercancel");
            rests("木", 1480);
            expect(rests("木", 3480)).toBe(false);
        });

        test("離した後に相手が入れ替わるか外れると終わる。戻っても出さない", () => {
            for (const next of ["井戸", null]) {
                touch();
                rests("木", 1000);
                rests("木", 1400);
                lift();
                expect(rests(next, 1480)).toBe(false);
                expect(mouse.isOver).toBe(false);
                expect(rests(next, 1900)).toBe(false);
                expect(rests("木", 1980)).toBe(false);
            }
        });

        test("止まった後は、押したまま動かしても、同じ相手の上なら true のまま", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            scene.pointerX = 150;
            expect(rests("木", 1480)).toBe(true);
            lift();
            expect(rests("木", 1560)).toBe(true);
        });

        test("止まった後に動かして相手から外れると終わる", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            scene.pointerX = 150;
            expect(rests("井戸", 1480)).toBe(false);
            expect(rests("井戸", 1900)).toBe(false);
            expect(mouse.isOver).toBe(false);
        });

        test("次に触れると、前の長押しは終わったと知らせて、待ち直す", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            lift();
            expect(onLeave).toHaveBeenCalledTimes(1); // 触れたとき
            touch();
            expect(onLeave).toHaveBeenCalledTimes(2);
            expect(rests("木", 1480)).toBe(false);
            expect(rests("木", 1880)).toBe(true);
        });

        test("2 本目の指を置くと、ピンチとして長押しをやめる", () => {
            touch();
            rests("木", 1000);
            rests("木", 1400);
            touch(false, 2);
            expect(mouse.isOver).toBe(false);
            expect(rests("木", 1480)).toBe(false);
            lift("pointerup", 2);
            expect(rests("木", 2000)).toBe(false);
        });

        test("ほかの指を離しても、長押しは続く", () => {
            touch();
            rests("木", 1000);
            lift("pointerup", 7);
            expect(rests("木", 1400)).toBe(true);
        });

        test("指を押している間も、マウスのボタンとは別に数える", () => {
            touch();
            browserWindow.dispatchEvent(Object.assign(new Event("pointermove"), { buttons: 1, pointerType: "touch", pointerId: 1 }));
            rests("木", 1000);
            expect(rests("木", 1400)).toBe(true);
        });
    });
});
