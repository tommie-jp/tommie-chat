import { NullEngine, Scene } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SceneFog } from "../src/SceneFog";

describe("SceneFog", () => {
    let engine: NullEngine;
    let scene: Scene;
    let fog: SceneFog;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        fog = new SceneFog(scene);
    });
    afterEach(() => engine.dispose());

    const isFoggy = () => scene.fogMode === Scene.FOGMODE_LINEAR;

    test("初めは、フォグを出す", () => {
        expect([isFoggy(), fog.enabled]).toEqual([true, true]);
    });

    test("設定で消したり出したりできる", () => {
        fog.setEnabled(false);
        expect([scene.fogMode, fog.enabled]).toEqual([Scene.FOGMODE_NONE, false]);
        fog.setEnabled(true);
        expect([isFoggy(), fog.enabled]).toEqual([true, true]);
    });

    test("一時的に消しても、フォグの設定は変わらず、戻すとまた出る", () => {
        fog.setHidden(true);
        expect([scene.fogMode, fog.enabled]).toEqual([Scene.FOGMODE_NONE, true]);
        fog.setHidden(false);
        expect(isFoggy()).toBe(true);
    });

    test("設定で消してあるフォグは、一時的に消すのをやめても出ない", () => {
        fog.setEnabled(false);
        fog.setHidden(true);
        fog.setHidden(false);
        expect([isFoggy(), fog.enabled]).toEqual([false, false]);
    });

    test("一時的に消している間に設定で出しても、消したまま。やめると出る", () => {
        fog.setEnabled(false);
        fog.setHidden(true);
        fog.setEnabled(true);
        expect([isFoggy(), fog.enabled]).toEqual([false, true]);
        fog.setHidden(false);
        expect(isFoggy()).toBe(true);
    });

    test("色と霞み始める距離は変えない (入り切りだけを受け持つ)", () => {
        scene.fogStart = 30;
        scene.fogEnd = 200;
        fog.setHidden(true);
        fog.setHidden(false);
        expect([scene.fogStart, scene.fogEnd]).toEqual([30, 200]);
    });
});
