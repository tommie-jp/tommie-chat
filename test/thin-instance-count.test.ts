import { FreeCamera, MeshBuilder, NullEngine, Scene, Vector3, type Mesh } from "@babylonjs/core";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { setThinInstanceCount } from "../src/ThinInstanceCount";

describe("setThinInstanceCount", () => {
    let engine: NullEngine;
    let scene: Scene;
    let source: Mesh;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 0, -10), scene);
        source = MeshBuilder.CreateBox("source", { size: 1 }, scene);
        source.alwaysSelectAsActiveMesh = true;
        source.thinInstanceSetBuffer("matrix", new Float32Array(16 * 4), 16, false);
    });
    afterEach(() => engine.dispose());

    const isDrawn = () => {
        scene.render();
        return scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length).includes(source);
    };

    test("0 個のときは、ひな形の箱を描かない", () => {
        source.thinInstanceCount = 0;
        expect(isDrawn()).toBe(true); // Babylon.js は、0 個だとひな形そのものを原点に描く
        setThinInstanceCount(source, 0);
        expect(isDrawn()).toBe(false);
    });

    test("1 個でもあれば描き、0 個に戻すとまた消える", () => {
        setThinInstanceCount(source, 0);
        setThinInstanceCount(source, 2);
        expect(source.thinInstanceCount).toBe(2);
        expect(isDrawn()).toBe(true);
        setThinInstanceCount(source, 0);
        expect(source.thinInstanceCount).toBe(0);
        expect(isDrawn()).toBe(false);
    });

    test("ブロックの個数は、必ずこの関数で変える", () => {
        expect(readFileSync("src/GameScene.ts", "utf8")).not.toMatch(/thinInstanceCount = /);
    });
});
