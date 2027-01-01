import { NullEngine, Scene } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { CloudSystem } from "../src/CloudSystem";

describe("CloudSystem", () => {
    let engine: NullEngine;
    let clouds: CloudSystem;
    beforeEach(() => {
        engine = new NullEngine();
        clouds = new CloudSystem(new Scene(engine), engine);
    });
    afterEach(() => engine.dispose());

    test("一時的に隠しても、雲の設定は変わらず、戻すとまた出る", () => {
        clouds.create();
        expect(clouds.mesh!.isEnabled()).toBe(true);
        clouds.setHidden(true);
        expect([clouds.mesh!.isEnabled(), clouds.enabled]).toEqual([false, true]);
        clouds.setHidden(false);
        expect(clouds.mesh!.isEnabled()).toBe(true);
    });

    test("設定で消してある雲は、隠すのをやめても出ない", () => {
        clouds.create();
        clouds.setEnabled(false);
        clouds.setHidden(true);
        clouds.setHidden(false);
        expect([clouds.mesh!.isEnabled(), clouds.enabled]).toEqual([false, false]);
        clouds.setHidden(true);
        clouds.setEnabled(true); // 隠している間に設定で出しても、隠したまま
        expect(clouds.mesh!.isEnabled()).toBe(false);
        clouds.setHidden(false);
        expect(clouds.mesh!.isEnabled()).toBe(true);
    });

    test("隠している間に作った雲は、隠れたままになる", () => {
        clouds.setHidden(true);
        clouds.create();
        expect(clouds.mesh!.isEnabled()).toBe(false);
        clouds.setHidden(false);
        expect(clouds.mesh!.isEnabled()).toBe(true);
    });
});
