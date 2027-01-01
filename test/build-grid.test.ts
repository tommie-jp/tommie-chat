import { FreeCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import type { GridMaterial } from "@babylonjs/materials";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { BuildGrid } from "../src/BuildGrid";

describe("BuildGrid", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => engine.dispose());

    const shown = () => scene.meshes.filter((mesh) => mesh.isEnabled());
    const widths = () => shown().map((mesh) => mesh.getBoundingInfo().boundingBox.extendSizeWorld.x * 2);

    test("出すと決めるまで何も描かず、消すと描かなくなる", () => {
        const grid = new BuildGrid(scene, 0.035);
        grid.setRoomSize(64);
        expect(shown()).toHaveLength(0);
        grid.setVisible(true);
        expect(shown()).toHaveLength(1);
        grid.setVisible(false);
        expect(shown()).toHaveLength(0);
    });

    test("部屋が変わると、出したまま新しい部屋の広さになる", () => {
        const grid = new BuildGrid(scene, 0.035);
        grid.setRoomSize(1024);
        grid.setVisible(true);
        expect(widths()).toEqual([1024]);
        grid.setRoomSize(64);
        expect(widths()).toEqual([64]);
        expect(scene.meshes).toHaveLength(1); // 前の部屋の分は残らない
        expect(scene.materials).toHaveLength(1);
    });

    test("1 マスおきの線だけを指定の高さに描き、クリックや、上に重なる印のじゃまをしない", () => {
        const grid = new BuildGrid(scene, 0.035);
        grid.setRoomSize(64);
        grid.setVisible(true);
        const [mesh] = shown();
        const material = mesh.material as GridMaterial;
        expect(mesh.getBoundingInfo().boundingBox.centerWorld.y).toBeCloseTo(0.035, 5);
        expect(material.gridRatio).toBe(1);
        expect(material.linesOnly).toBe(true);
        expect(mesh.isPickable).toBe(false);
        expect(material.disableDepthWrite).toBe(true);
    });
});
