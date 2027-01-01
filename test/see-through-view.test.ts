import { readFileSync } from "node:fs";
import { FreeCamera, Mesh, NullEngine, Ray, Scene, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NatureKitView, TOWN_URL } from "../src/NatureKitView";
import { SceneryModel } from "../src/SceneryModel";
import type { SceneryItem } from "../src/ScenerySystem";
import { FADED_VISIBILITY, SeeThroughView } from "../src/SeeThroughView";

vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            actual.ImportMeshAsync(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

/** 倍率 6 の家。左右は -2.4〜2.4、前後は -2.3〜2.8、高さは 5.6 マス */
const home: SceneryItem = { kind: "town", model: "home_A", x: 0, z: 0, rot: 0, scale: 6, color: "#ffffff" };
const BEHIND = new Vector3(0, 0, 5);
const IN_FRONT = new Vector3(0, 0, -5);

describe("SeeThroughView (町の建物)", () => {
    let engine: NullEngine;
    let scene: Scene;
    let player: Vector3;
    let camera: FreeCamera;
    let view: SeeThroughView;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new FreeCamera("cam", new Vector3(0, 4, -12), scene); // 家の正面から見る
        player = IN_FRONT.clone();
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(50);
        view = new SeeThroughView(scene, new NatureKitView(scene, TOWN_URL, null), () => player);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const render = (frames = 20) => { for (let i = 0; i < frames; i++) scene.render(); };
    const meshAt = (x: number) => scene.meshes.find((mesh) => Math.abs(mesh.getBoundingInfo().boundingBox.centerWorld.x - x) < 1) as Mesh;

    test("アバターを隠す建物だけを薄くし、隠さなくなったら元に戻す", async () => {
        await view.set([home, { ...home, x: 20 }]);
        render();
        expect([meshAt(0).visibility, meshAt(20).visibility]).toEqual([1, 1]);
        player = BEHIND;
        render();
        expect([meshAt(0).visibility, meshAt(20).visibility]).toEqual([FADED_VISIBILITY, 1]);
        player = IN_FRONT;
        render();
        expect(meshAt(0).visibility).toBe(1);
    });

    test("一度に変えず、少しずつ薄くする", async () => {
        await view.set([home]);
        player = BEHIND;
        render(2);
        expect(meshAt(0).visibility).toBeLessThan(1);
        expect(meshAt(0).visibility).toBeGreaterThan(FADED_VISIBILITY);
    });

    test("カメラを回して、建物が間に入ったときも薄くする", async () => {
        player = BEHIND;
        camera.position.set(0, 4, 15); // アバターの側から見る
        await view.set([home]);
        render();
        expect(meshAt(0).visibility).toBe(1);
        camera.position.set(0, 4, -12);
        render();
        expect(meshAt(0).visibility).toBe(FADED_VISIBILITY);
    });

    test("向きを変えた建物でも、見た目どおりの場所で判定する", async () => {
        const gate = { ...home, model: "wall_straight" }; // 左右 12 マス、前後 4.8 マス
        player = new Vector3(5, 0, 5);
        camera.position.set(5, 4, -12);
        await view.set([gate]);
        render();
        expect(meshAt(0).visibility).toBe(FADED_VISIBILITY);
        await view.set([{ ...gate, rot: Math.PI / 2 }]);
        render();
        expect(meshAt(0).visibility).toBe(1);
    });

    test("建物の中に入っても薄くする", async () => {
        await view.set([home]);
        player = Vector3.Zero();
        render();
        expect(meshAt(0).visibility).toBe(FADED_VISIBILITY);
    });

    test("形の端で点滅しないよう、一度薄くしたら、囲む箱から外れるまで薄いままにする", async () => {
        // 屋根の三角の脇。形には当たらないが、囲む箱には入っている
        const beside = (y: number) => { player = new Vector3(2.3, y, 5); camera.position.set(2.3, y + 0.9, -12); };
        await view.set([home]);
        beside(4);
        render();
        expect(meshAt(0).visibility).toBe(1);
        player = BEHIND;
        camera.position.set(0, 4, -12);
        render();
        beside(4);
        render();
        expect(meshAt(0).visibility).toBe(FADED_VISIBILITY);
    });

    test("薄くした建物だけが、裏側の面を重ねて見せないための先描きをする", async () => {
        await view.set([home, { ...home, x: 20 }]);
        player = BEHIND;
        render();
        expect(meshAt(0).material!.needDepthPrePass).toBe(true);
        expect(meshAt(20).material!.needDepthPrePass).toBe(false);
        player = IN_FRONT;
        render();
        expect(meshAt(0).material).toBe(meshAt(20).material);
    });

    test("建物の中や長い壁の裏でも名札が消えないよう、薄くした建物は半透明の物の最後に描く", async () => {
        await view.set([home]);
        const before = meshAt(0).alphaIndex;
        const nameTag = new Mesh("nameTag", scene);
        player = BEHIND;
        render();
        expect(meshAt(0).alphaIndex).toBeGreaterThan(nameTag.alphaIndex);
        nameTag.dispose();
        player = IN_FRONT;
        render();
        expect(meshAt(0).alphaIndex).toBe(before);
    });

    test("置き直しても続けて働き、空にすると消えて計算も止まる", async () => {
        // Babylon.js は、解除した登録を一拍遅れて一覧から消す
        const countObservers = async () => {
            await new Promise((resolve) => setTimeout(resolve));
            return scene.onBeforeRenderObservable.observers.length;
        };
        const before = await countObservers();
        await view.set([home]);
        await view.set([home]);
        expect(await countObservers()).toBe(before + 1);
        player = BEHIND;
        render();
        expect(scene.meshes).toHaveLength(1);
        expect(meshAt(0).visibility).toBe(FADED_VISIBILITY);
        await view.set([]);
        render();
        expect(scene.meshes).toHaveLength(0);
        expect(await countObservers()).toBe(before);
    });

    test("マウスを載せた建物が分かる", async () => {
        await view.set([home]);
        expect(view.pick(new Ray(new Vector3(0, 50, 0), Vector3.Down(), 100))?.item).toBe(home);
    });
});

describe("SeeThroughView (まとめて描く物)", () => {
    /** 倍率 15 のオベリスク。左右と前後は -2.3〜2.3、高さは 13 マス */
    const obelisk: SceneryItem = { kind: "kit", model: "statue_obelisk", x: 0, z: 0, rot: 0, scale: 15, color: "#9286e0" };
    const cliff: SceneryItem = { kind: "kit", model: "cliff_block_stone", x: 9, z: 0, rot: 0, scale: 7.5, color: "#ffffff" };
    /** 倍率 4 の木。葉は高さ 1.5 マスより上で、その下は細い幹 */
    const tree: SceneryItem = { kind: "tree", model: "tree_default", x: 0, z: 0, rot: 0, scale: 4, color: "#5fbf4a" };
    let engine: NullEngine;
    let scene: Scene;
    let player: Vector3;
    let camera: FreeCamera;
    let kit: NatureKitView;
    let view: SeeThroughView;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new FreeCamera("cam", new Vector3(0, 4, -12), scene);
        player = IN_FRONT.clone();
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(50);
        kit = new NatureKitView(scene);
        view = new SeeThroughView(scene, kit, () => player, 3);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const render = (frames = 20) => { for (let i = 0; i < frames; i++) scene.render(); };
    const faded = () => scene.meshes.filter((mesh) => mesh.visibility < 1);
    /** まとめたメッシュが、実際に面を描いている左右の範囲 */
    const drawnX = (mesh: Mesh) => {
        const [positions, indices] = [mesh.getVerticesData("position")!, mesh.getIndices()!];
        const xs: number[] = [];
        for (let i = 0; i < indices.length; i += 3) {
            if (indices[i] !== indices[i + 1]) xs.push(...[0, 1, 2].map((k) => positions[indices[i + k] * 3]));
        }
        return [Math.min(...xs), Math.max(...xs)];
    };

    test("アバターを隠す物だけを、まとめたメッシュから抜き出して薄くし、隠さなくなったら戻す", async () => {
        await view.set([obelisk, cliff]);
        render();
        expect(scene.meshes).toHaveLength(1); // ふだんは 1 つにまとめて描く
        const merged = scene.meshes[0] as Mesh;
        const indices = Array.from(merged.getIndices()!);
        player = BEHIND;
        render();
        expect(faded().map((mesh) => mesh.visibility)).toEqual([FADED_VISIBILITY]);
        expect(faded()[0].getBoundingInfo().boundingBox.maximumWorld.x).toBeCloseTo(2.3, 1);
        expect(merged.visibility).toBe(1);
        expect(drawnX(merged)[0]).toBeGreaterThan(5); // 崖だけが残る
        player = IN_FRONT;
        render();
        expect(scene.meshes).toEqual([merged]);
        expect(Array.from(merged.getIndices()!)).toEqual(indices);
    });

    test("中に入っても薄くする", async () => {
        await view.set([cliff, obelisk]);
        player = new Vector3(9, 0, 0);
        camera.position.set(9, 4, -12);
        render();
        expect(faded()).toHaveLength(1);
        expect(faded()[0].getBoundingInfo().boundingBox.centerWorld.x).toBeCloseTo(9, 1);
    });

    test("重なって隠す物は、どれも薄くする", async () => {
        await view.set([obelisk, { ...cliff, x: 0, z: -5, scale: 4 }]);
        player = BEHIND;
        render();
        expect(faded()).toHaveLength(2);
    });

    test("頭より低い物では薄くしない", async () => {
        await view.set([{ ...cliff, x: 0, scale: 1.2 }]);
        camera.position.set(0, 1, -12);
        player = new Vector3(0, 0, 1);
        render();
        expect(faded()).toHaveLength(0);
    });

    test("細い幹の裏では薄くせず、葉の裏に隠れたら薄くする", async () => {
        await view.set([tree, { ...tree, x: 30 }]);
        player = new Vector3(0, 0, 3);
        camera.position.set(0, 1, -12); // 低い所から見ると、間にあるのは幹だけ
        render();
        expect(faded()).toHaveLength(0);
        camera.position.set(0, 9, -5); // 上から見ると、葉が間に入る
        render();
        expect(faded()).toHaveLength(1);
    });

    test("いくつかの物が分けて隠すときも、合わせて体がほぼ見えなければ、どれも薄くする", async () => {
        const besideTrunk = { ...cliff, x: -1.2, scale: 2 }; // 左の端だけを隠す
        player = new Vector3(0, 0, 3);
        camera.position.set(0, 1, -12);
        await view.set([besideTrunk]);
        render();
        expect(faded()).toHaveLength(0);
        await view.set([besideTrunk, tree]); // 幹が頭と胸を隠す
        render();
        expect(faded()).toHaveLength(2);
    });

    test("薄くしている間に置き直しても、前の物を残さない", async () => {
        await view.set([obelisk, cliff]);
        player = BEHIND;
        render();
        await view.set([obelisk, { ...cliff, x: 10 }]);
        expect(scene.meshes).toHaveLength(1);
        render();
        expect(faded()).toHaveLength(1);
        await view.set([]);
        render();
        expect(scene.meshes).toHaveLength(0);
    });
});

describe("SeeThroughView (1 種類ずつの GLB)", () => {
    test("部品ごとに材質が違う井戸も、裏に立つと全部の部品を薄くし、離れたら元の材質に戻す", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 3, -10), scene);
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(50);
        const player = new Vector3(0, 0, -4);
        const well: SceneryItem = { kind: "well", x: 0, z: 0, rot: 0, scale: 2.6, color: "#ffffff" };
        const view = new SeeThroughView(scene, new SceneryModel(scene, "/models/nature/well.glb", null), () => player);
        const render = () => { for (let i = 0; i < 20; i++) scene.render(); };
        await view.set([well, { ...well, x: 5 }]);
        const shown = (x: number) => scene.meshes.filter((mesh) => mesh.isEnabled() && Math.abs(mesh.getBoundingInfo().boundingBox.centerWorld.x - x) < 2);
        render();
        const before = shown(0).map((mesh) => mesh.material);
        expect(before.length).toBeGreaterThan(0);
        player.z = 1.6;
        render();
        expect(new Set(shown(0).map((mesh) => mesh.visibility))).toEqual(new Set([FADED_VISIBILITY]));
        expect(shown(0).every((mesh) => mesh.material!.needDepthPrePass)).toBe(true);
        expect(shown(5).every((mesh) => mesh.visibility === 1)).toBe(true);
        player.z = -4;
        render();
        expect(shown(0).map((mesh) => mesh.material)).toEqual(before);
        vi.restoreAllMocks();
        engine.dispose();
    });
});

describe("NatureKitView を 1 個ずつ分けて使う", () => {
    test("近くにある物もまとめず、どのメッシュがどの物かが分かる", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const kit = new NatureKitView(scene, TOWN_URL, null);
        const items = [home, { ...home, x: 6 }];
        await kit.set(items);
        expect(kit.parts.map((part) => part.items)).toEqual([[items[0]], [items[1]]]);
        expect(kit.parts.map((part) => part.mesh)).toEqual(scene.meshes);
        await kit.set([]);
        expect(kit.parts).toEqual([]);
        engine.dispose();
    });
});
