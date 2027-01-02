import { NullEngine, Scene, VertexBuffer, type StandardMaterial } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GROUND_KIND_COLORS, GroundPlanPreview } from "../src/GroundPlanPreview";

const SIZE = 4;
const HEIGHT = 0.05;

describe("GroundPlanPreview", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });
    afterEach(() => engine.dispose());

    const meshes = () => scene.meshes.filter((mesh) => mesh.name.startsWith("groundPlanPreview_"));
    const color = (name: string) => (scene.getMeshByName(name)!.material as StandardMaterial).emissiveColor.toHexString().toLowerCase();

    test("種類ごとに 1 つのメッシュにまとめ、その種類の色で出す", () => {
        const preview = new GroundPlanPreview(scene, HEIGHT, () => SIZE);
        preview.show([[0, 0, 1], [0, -1, 1], [2, 3, 2], [5, 5, 0]]);
        expect(meshes().map((mesh) => mesh.name).sort()).toEqual(["groundPlanPreview_erase", "groundPlanPreview_path", "groundPlanPreview_river"]);
        expect(color("groundPlanPreview_path")).toBe(GROUND_KIND_COLORS.path);
        expect(color("groundPlanPreview_river")).toBe(GROUND_KIND_COLORS.river);
        expect(color("groundPlanPreview_erase")).toBe(GROUND_KIND_COLORS.erase);
        expect(scene.getMeshByName("groundPlanPreview_path")!.getTotalVertices()).toBe(8); // 2 枚 × 4 頂点
        expect(meshes().every((mesh) => !mesh.isPickable)).toBe(true);
    });

    test("板は、タイルの中に収まり、決めた高さに置く", () => {
        const preview = new GroundPlanPreview(scene, HEIGHT, () => SIZE);
        preview.show([[2, -3, 2]]);
        const positions = [...scene.getMeshByName("groundPlanPreview_river")!.getVerticesData(VertexBuffer.PositionKind)!];
        const xs = positions.filter((_, i) => i % 3 === 0);
        const ys = positions.filter((_, i) => i % 3 === 1);
        const zs = positions.filter((_, i) => i % 3 === 2);
        expect(Math.min(...xs)).toBeGreaterThan(2 * SIZE);
        expect(Math.max(...xs)).toBeLessThan(3 * SIZE);
        expect(Math.min(...zs)).toBeGreaterThan(-3 * SIZE);
        expect(Math.max(...zs)).toBeLessThan(-2 * SIZE);
        expect(new Set(ys.map((y) => y.toFixed(3)))).toEqual(new Set([HEIGHT.toFixed(3)]));
    });

    test("出し直すと前の下見は消え、hide で全部消える", () => {
        const preview = new GroundPlanPreview(scene, HEIGHT, () => SIZE);
        preview.show([[0, 0, 1], [1, 0, 2]]);
        preview.show([[0, 0, 2]]);
        expect(meshes().map((mesh) => mesh.name)).toEqual(["groundPlanPreview_river"]);
        preview.hide();
        expect(meshes()).toEqual([]);
        preview.hide(); // 2 回呼んでも落ちない
    });

    test("地面を読み込む前と、知らない種類は、何も出さない", () => {
        const notLoaded = new GroundPlanPreview(scene, HEIGHT, () => null);
        notLoaded.show([[0, 0, 1]]);
        expect(meshes()).toEqual([]);
        const preview = new GroundPlanPreview(scene, HEIGHT, () => SIZE);
        preview.show([[0, 0, 9]]);
        expect(meshes()).toEqual([]);
    });
});
