import { readFileSync } from "node:fs";
import { Color3, FreeCamera, MeshBuilder, NullEngine, Ray, Scene, StandardMaterial, Vector3, VertexBuffer, type Mesh } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ITEMS_URL, NatureKitView, TOWN_URL } from "../src/NatureKitView";
import type { SceneryItem } from "../src/ScenerySystem";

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

/** サーバー側の一覧。1 行に 1 つ、名前と大きさ (倍率 1 のとき) が書いてある */
const models = [...readFileSync("nakama/go_src/scenery_kit_models.go", "utf8").matchAll(/\{"(\w+)", (.+?)\}/g)]
    .map(([, name, box]) => ({ name, box: box.split(",").map(Number) }));
/** サーバーが景色に置くアイテムの名前 */
const placedItems = [...readFileSync("nakama/go_src/scenery.go", "utf8").matchAll(/Kind: "item", Model: "(\w+)"/g)].map(([, name]) => name);
const itemNames = ["bomb", "coin", "key", "mug", "potion_blue", "potion_red", "shield", "spellbook", "staff", "sword", "torch"];
/** サーバー側の、町の建物と小物の一覧 */
const townModels = [...readFileSync("nakama/go_src/scenery_town_models.go", "utf8").matchAll(/\{"(\w+)", (-.+?)\}/g)]
    .map(([, name, box]) => ({ name, box: box.split(",").map(Number) }));
const palm: SceneryItem = { kind: "kit", model: "tree_palm", x: 10, z: 50, rot: 0, scale: 2, color: "#ffffff" };

/** 三角形の巻き方から決まる向きが、法線と同じ側か (1) 反対側か (-1)。混ざっていれば両方を返す */
function windingOf(mesh: Mesh): number[] {
    const [p, n, idx] = [mesh.getVerticesData(VertexBuffer.PositionKind)!, mesh.getVerticesData(VertexBuffer.NormalKind)!, mesh.getIndices()!];
    const at = (data: ArrayLike<number>, i: number) => new Vector3(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
    const sides = new Set<number>();
    for (let i = 0; i < idx.length; i += 3) {
        const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
        const face = Vector3.Cross(at(p, b).subtract(at(p, a)), at(p, c).subtract(at(p, a)));
        sides.add(Math.sign(Vector3.Dot(face, at(n, a))));
    }
    return [...sides];
}

describe("NatureKitView", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        mocks.importMesh.mockClear();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const view = () => new NatureKitView(scene);
    const bounds = () => {
        const boxes = scene.meshes.map((m) => m.getBoundingInfo().boundingBox);
        const of = (k: "x" | "y" | "z") => [Math.min(...boxes.map((b) => b.minimumWorld[k])), Math.max(...boxes.map((b) => b.maximumWorld[k]))];
        return { x: of("x"), y: of("y"), z: of("z") };
    };

    test("サーバーの一覧にある 329 個すべてを、一覧どおりの大きさで描ける", async () => {
        expect(models).toHaveLength(329);
        const warn = vi.spyOn(console, "warn");
        const kit = view();
        for (const { name, box: [x0, x1, z0, z1, height] } of models) {
            await kit.set([{ ...palm, model: name, x: 0, z: 0, scale: 1 }]);
            const { x, y, z } = bounds();
            expect([...x, ...z, y[1]].map((v, i) => Math.abs(v - [x0, x1, z0, z1, height][i]) < 0.03), name).toEqual(Array(5).fill(true));
            expect(y[0]).toBeGreaterThan(-0.001);
        }
        expect(warn).not.toHaveBeenCalled();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
    });

    test("近くの物は 1 つのメッシュにまとめ、離れた物は分ける", async () => {
        await view().set([palm, { ...palm, model: "rock_tallA", x: 11 }, { ...palm, x: -200 }]);
        expect(scene.meshes).toHaveLength(2);
        for (const mesh of scene.meshes) {
            expect(mesh.material).toBeInstanceOf(StandardMaterial);
            expect(mesh.isPickable).toBe(false);
        }
        expect(scene.materials).toHaveLength(1);
    });

    test("向き・大きさ・場所・色を、1 個ずつ変えられる", async () => {
        const kit = view();
        await kit.set([{ ...palm, model: "canoe" }]);
        const before = bounds();
        await kit.set([{ ...palm, model: "canoe", rot: Math.PI / 2, scale: 4, color: "#ff0000" }]);
        const after = bounds();
        const size = ([low, high]: number[]) => high - low;
        expect(size(after.z)).toBeCloseTo(size(before.x) * 2, 2);
        expect(size(after.x)).toBeCloseTo(size(before.z) * 2, 2);
        const colors = (scene.meshes[0] as Mesh).getVerticesData(VertexBuffer.ColorKind)!;
        expect(Array.from(colors).filter((_, i) => i % 4 === 1 || i % 4 === 2).every((v) => v === 0)).toBe(true);
    });

    test("木は、全種類で葉だけが色を変え、幹は元の色のまま", async () => {
        const kit = view();
        const colorsOf = async (kind: string, model: string, color: string) => {
            await kit.set([{ ...palm, kind, model, color }]);
            const data = (scene.meshes[0] as Mesh).getVerticesData(VertexBuffer.ColorKind)!;
            return Array.from({ length: data.length / 4 }, (_, i) => Color3.FromArray(data, i * 4).toHexString().toLowerCase());
        };
        const trees = models.filter(({ name }) => name.startsWith("tree_"));
        expect(trees).toHaveLength(61);
        for (const { name } of trees) {
            const [before, after] = [await colorsOf("kit", name, "#ffffff"), await colorsOf("tree", name, "#123456")];
            const trunk = before.filter((_, i) => after[i] !== "#123456");
            expect(trunk.length, name).toBeLessThan(after.length);
            expect(after.filter((color) => color !== "#123456"), name).toEqual(trunk);
            expect(trunk.length > 0 || name.startsWith("tree_pineGround"), name).toBe(true); // この 2 種類だけは幹が見えない
        }
    });

    test("まとめる広さを変えられる。木のように離れて立つ物は、広くまとめて描画回数を減らす", async () => {
        const trees = [{ ...palm, x: 0, z: 0 }, { ...palm, x: 40, z: -40 }, { ...palm, x: 100, z: 0 }];
        await new NatureKitView(scene, undefined, 100).set(trees);
        expect(scene.meshes).toHaveLength(2); // 開始地点のまわりは 1 つにまとまる
    });

    test("同じ GLB を使う表示どうしでは、読み込みを 1 回で済ませる", async () => {
        await Promise.all([view().set([palm]), view().set([palm])]);
        expect(scene.meshes).toHaveLength(2);
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
    });

    test("光線を当てると、まとめたメッシュの中のどの物かが分かる", async () => {
        const kit = view();
        const rock = { ...palm, model: "rock_tallA", x: 13 };
        const down = (x: number, z: number) => new Ray(new Vector3(x, 50, z), new Vector3(0, -1, 0), 1000);
        expect(kit.pick(down(13, 50))).toBeNull(); // まだ読み込んでいない
        await kit.set([palm, rock]);
        expect(kit.pick(down(13, 50))?.item).toBe(rock);
        expect(kit.pick(down(10, 50))?.item).toBe(palm);
        expect(kit.pick(down(30, 50))).toBeNull();
        await kit.set([]);
        expect(kit.pick(down(13, 50))).toBeNull();
    });

    test("表を外から見える向きに保つ", async () => {
        await view().set([{ ...palm, model: "statue_block", rot: 1 }]);
        const [kit, box] = [scene.meshes[0] as Mesh, MeshBuilder.CreateBox("box", {}, scene)];
        expect(windingOf(kit)).toEqual(windingOf(box)); // Babylon.js が作る箱と同じ巻き方
    });

    test("知らない名前は警告して飛ばし、空にすると消える", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const kit = view();
        await kit.set([{ ...palm, model: "nothing" }, palm]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(scene.meshes).toHaveLength(1);
        await kit.set([]);
        expect(scene.meshes).toHaveLength(0);
    });

    test("置く物がなければ読み込まず、読めなければ次にやり直す", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const kit = view();
        await kit.set([]);
        expect(mocks.importMesh).not.toHaveBeenCalled();
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        await kit.set([palm]);
        expect(warn).toHaveBeenCalledTimes(1);
        await kit.set([palm]);
        expect(scene.meshes).toHaveLength(1);
    });

    test("読み込みを待つ間に空になったら、出さない", async () => {
        const kit = view();
        await Promise.all([kit.set([palm]), kit.set([])]);
        expect(scene.meshes).toHaveLength(0);
    });

    test("RPG のアイテムも、別の GLB から同じ方法で描ける", async () => {
        const warn = vi.spyOn(console, "warn");
        const items = new NatureKitView(scene, ITEMS_URL);
        for (const model of itemNames) {
            await items.set([{ ...palm, kind: "item", model, scale: 1 }]);
            const { y } = bounds();
            expect(y[1], model).toBeGreaterThan(0.1);
            expect(y[1], model).toBeLessThan(2);
            expect(y[0], model).toBeLessThan(0.02); // 浮いていない
        }
        await items.set(itemNames.map((model) => ({ ...palm, kind: "item", model })));
        expect(scene.meshes).toHaveLength(1);
        expect(warn).not.toHaveBeenCalled();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
    });

    test("町の建物と小物 20 個も、別の GLB から一覧どおりの大きさで描ける", async () => {
        expect(townModels).toHaveLength(20);
        const warn = vi.spyOn(console, "warn");
        const town = new NatureKitView(scene, TOWN_URL);
        for (const { name, box: [x0, x1, z0, z1, height] } of townModels) {
            await town.set([{ ...palm, kind: "town", model: name, x: 0, z: 0, scale: 1 }]);
            const { x, y, z } = bounds();
            expect([...x, ...z, y[1]].map((v, i) => Math.abs(v - [x0, x1, z0, z1, height][i]) < 0.011), name).toEqual(Array(5).fill(true));
            expect(y[0], name).toBeCloseTo(0.003, 3); // 地面に載っている
        }
        await town.set(townModels.map(({ name }) => ({ ...palm, kind: "town", model: name })));
        expect(scene.meshes).toHaveLength(1);
        expect(warn).not.toHaveBeenCalled();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
    });

    test("サーバーは、GLB にあるアイテムを全種類置く", () => {
        expect([...new Set(placedItems)].sort()).toEqual(itemNames);
    });

    test("ポーションは瓶だけが赤と青で、コルクの色は同じ", async () => {
        const colorsOf = async (model: string) => {
            await items.set([{ ...palm, kind: "item", model }]);
            const data = (scene.meshes[0] as Mesh).getVerticesData(VertexBuffer.ColorKind)!;
            return Array.from({ length: data.length / 4 }, (_, i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
        };
        const items = new NatureKitView(scene, ITEMS_URL);
        const [red, blue] = [await colorsOf("potion_red"), await colorsOf("potion_blue")];
        const isCork = ([r, g, b]: number[]) => r > g && g > b * 1.2;
        expect(red.some(([r, g, b]) => r > g * 2 && r > b * 2)).toBe(true);
        expect(blue.some(([r, g, b]) => b > r * 2 && b > g * 1.5)).toBe(true);
        expect(blue.filter(isCork).length).toBeGreaterThan(0);
    });
});
