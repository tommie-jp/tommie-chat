import { readFileSync } from "node:fs";
import { FreeCamera, Matrix, NullEngine, Ray, Scene, StandardMaterial, Vector3, VertexBuffer, type Mesh } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SceneryModel } from "../src/SceneryModel";
import type { SceneryItem } from "../src/ScenerySystem";
import { TOP_PAINT } from "../src/TopView";

const mocks = vi.hoisted(() => ({ importMesh: vi.fn() }));
vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    mocks.importMesh.mockImplementation(actual.ImportMeshAsync);
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            mocks.importMesh(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

const URL = "/models/nature/tree_oak.glb";
const green: SceneryItem = { kind: "tree", x: 10, z: -4, rot: 0, scale: 2, color: "#00ff00" };
const pink: SceneryItem = { ...green, x: -6, scale: 3, color: "#ff8080" };

describe("SceneryModel", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        mocks.importMesh.mockClear();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const meshes = () => scene.meshes as Mesh[];
    const shown = () => meshes().filter((m) => m.isEnabled());
    const byMaterial = (name: string) => shown().find((m) => m.material?.name === name)!;

    test("置く物があるまで読み込まず、何度置き直しても読み込みは 1 回だけ", async () => {
        const model = new SceneryModel(scene, URL);
        await model.set([]);
        expect(mocks.importMesh).not.toHaveBeenCalled();
        await model.set([green]);
        await model.set([green, pink]);
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
        expect(shown()).toHaveLength(2); // 葉と幹だけ。何本置いても増えない
        expect(shown().map((m) => m.thinInstanceCount)).toEqual([2, 2]);
    });

    test("離れた所の物は別のメッシュに分け、画面に入らない分を描かずに済ませる", async () => {
        const model = new SceneryModel(scene, URL);
        await model.set([green, { ...green, x: 400 }, pink, { ...green, x: 400, z: 10 }, { ...green, z: -400 }]);
        const leaves = shown().filter((m) => m.material?.name === "tint");
        expect(leaves.map((m) => m.thinInstanceCount)).toEqual([2, 2, 1]);
        expect(shown()).toHaveLength(6); // 葉と幹が 3 か所ずつ
        const centers = leaves.map((m) => m.getBoundingInfo().boundingBox.centerWorld);
        expect(centers.map(({ x, z }) => [Math.round(x / 100) + 0, Math.round(z / 100) + 0])).toEqual([[0, 0], [4, 0], [0, -4]]); // + 0 は -0 をそろえるため
        await model.set([green]);
        expect(shown()).toHaveLength(2); // 置き直すと、前の分は残らない
    });

    test("軽い材質に替え、クリックは下の地面へ通す", async () => {
        await new SceneryModel(scene, URL).set([green]);
        for (const mesh of shown()) {
            expect(mesh.material).toBeInstanceOf(StandardMaterial);
            expect(mesh.isPickable).toBe(false);
        }
        expect(scene.materials.every((m) => m instanceof StandardMaterial)).toBe(true);
    });

    test("色は tint の部品だけに付ける", async () => {
        await new SceneryModel(scene, URL).set([green, pink]);
        const colorsOf = (name: string) => byMaterial(name)._userThinInstanceBuffersStorage?.data.instanceColor;
        expect([...colorsOf("tint")].map((v) => Math.round(v * 100) / 100)).toEqual([0, 1, 0, 1, 1, 0.5, 0.5, 1]);
        expect(colorsOf("bark")).toBeUndefined();
    });

    test("指定した位置と大きさで、地面に立つ", async () => {
        await new SceneryModel(scene, URL).set([green]);
        const mesh = byMaterial("bark");
        expect(mesh.computeWorldMatrix(true).equals(Matrix.Identity())).toBe(true); // 向きや反転は形に焼き込み済み
        const [at] = mesh.thinInstanceGetWorldMatrices();
        const ys: number[] = [];
        const pos = [...byMaterial("tint").getVerticesData(VertexBuffer.PositionKind)!];
        for (let i = 0; i < pos.length; i += 3) ys.push(Vector3.TransformCoordinates(Vector3.FromArray(pos, i), at).y);
        expect(Math.max(...ys)).toBeCloseTo(2 * 1.176, 1);
        expect(at.getTranslation().asArray()).toEqual([10, 0, -4]);
    });

    test("光線を当てた木が分かり、読み込む前や空のときは何も返さない", async () => {
        const trees = new SceneryModel(scene, "/models/nature/tree_oak.glb");
        const at = (x: number): SceneryItem => ({ kind: "tree", x, z: 0, rot: 1, scale: 3, color: "#ffffff" });
        const look = (x: number) => new Ray(new Vector3(x, 2.5, -20), new Vector3(0, 0, 1), 1000);
        expect(trees.pick(look(0))).toBeNull();
        const [left, right] = [at(0), at(10)];
        await trees.set([left, right]);
        expect(trees.pick(look(0))).toMatchObject({ item: left, isExact: true });
        expect(trees.pick(look(10))?.item).toBe(right);
        expect(trees.pick(look(5))).toBeNull();
        await trees.set([]);
        expect(trees.pick(look(0))).toBeNull();
    });

    test("空にすると消え、また置くと出る", async () => {
        const model = new SceneryModel(scene, URL);
        await model.set([green]);
        await model.set([]);
        expect(shown()).toHaveLength(0);
        await model.set([pink]);
        expect(shown()).toHaveLength(2);
    });

    test("読み込みを待つ間に空になったら、出さない", async () => {
        const model = new SceneryModel(scene, URL);
        const first = model.set([green]);
        await Promise.all([first, model.set([])]);
        expect(shown()).toHaveLength(0);
    });

    test.each(["lantern", "well", "barrel"])("画像のあるモデル %s は、画像を引き継いで 1 回で描く", async (name) => {
        await new SceneryModel(scene, `/models/nature/${name}.glb`).set([green, pink]);
        expect(shown()).toHaveLength(1);
        expect((shown()[0].material as StandardMaterial).diffuseTexture).not.toBeNull();
    });

    test("部品どうしで材質を共有するモデルも、全部の部品を画像つきで描く", async () => {
        await new SceneryModel(scene, "/models/treasure/treasure_chest.glb").set([green]);
        expect(shown()).toHaveLength(3); // ふた・箱・金貨
        expect(shown().every((m) => (m.material as StandardMaterial).diffuseTexture)).toBe(true);
        expect(scene.materials).toHaveLength(1);
    });

    test.each([["stump", 2], ["rock", 1], ["mushroom", 2], ["fence", 1], ["sign", 3]])("%s は、%i 回の描画で地面の上に立つ", async (name, parts) => {
        await new SceneryModel(scene, `/models/nature/${name}.glb`).set([green]);
        expect(shown()).toHaveLength(parts);
        const lowest = Math.min(...shown().map((m) => m.getBoundingInfo().boundingBox.minimumWorld.y));
        expect(lowest).toBeCloseTo(0, 2);
        expect(shown().some((m) => m.material?.name === "tint")).toBe(name === "rock" || name === "mushroom");
    });

    test("読み込めなければ警告を出し、次に置くときにやり直す", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        const model = new SceneryModel(scene, URL);
        await model.set([green]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(shown()).toHaveLength(0);
        await model.set([green]);
        expect(shown()).toHaveLength(2);
    });

    test("ミニマップに描く形は、材質の色を頂点に持ち、tint の部品だけに、置いた物の色を掛ける印を付ける", async () => {
        const model = new SceneryModel(scene, URL);
        const top = await model.loadTopShape();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
        await model.set([green]);
        expect(mocks.importMesh).toHaveBeenCalledTimes(1); // 表示と同じ読み込みを使う
        const [colors, paints] = [Array.from(top.colors), Array.from(top.paints!)];
        const vertices = top.positions.length / 3;
        expect(colors).toHaveLength(vertices * 4);
        expect(paints).toHaveLength(vertices);
        expect(Math.max(...Array.from(top.indices))).toBe(vertices - 1);
        const colorOf = (paint: number) => {
            const vertex = paints.indexOf(paint);
            return colors.slice(vertex * 4, vertex * 4 + 3).map((value) => Math.round(value * 100) / 100);
        };
        expect(colorOf(TOP_PAINT.tinted)).toEqual([1, 1, 1]); // 葉は白で、置いた木の色がそのまま出る
        expect(colorOf(TOP_PAINT.plain)).toEqual([0.42, 0.29, 0.2]); // 幹
        expect(new Set(paints)).toEqual(new Set([TOP_PAINT.tinted, TOP_PAINT.plain]));
    });

    test("画像で色を付けた部品は、決めた色で描く", async () => {
        const top = await new SceneryModel(scene, "/models/nature/well.glb").loadTopShape();
        expect(Array.from(top.colors).slice(0, 4).map((value) => Math.round(value * 100) / 100)).toEqual([0.55, 0.47, 0.38, 1]);
        expect(new Set(Array.from(top.paints!))).toEqual(new Set([TOP_PAINT.plain]));
    });

    test("形を読み込めなければ失敗を伝え、次にやり直せる", async () => {
        mocks.importMesh.mockRejectedValueOnce(new Error("読めない"));
        const model = new SceneryModel(scene, URL);
        await expect(model.loadTopShape()).rejects.toThrow("読めない");
        expect((await model.loadTopShape()).positions.length).toBeGreaterThan(0);
    });
});
