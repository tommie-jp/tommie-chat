import { readFileSync } from "node:fs";
import { FreeCamera, Mesh, NullEngine, Ray, Scene, Vector3 } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NatureKitView, TOWN_URL } from "../src/NatureKitView";
import type { SceneryItem } from "../src/ScenerySystem";
import { FADED_VISIBILITY, TownView } from "../src/TownView";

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

describe("TownView", () => {
    let engine: NullEngine;
    let scene: Scene;
    let player: Vector3;
    let camera: FreeCamera;
    let view: TownView;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new FreeCamera("cam", new Vector3(0, 4, -12), scene); // 家の正面から見る
        player = IN_FRONT.clone();
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(50);
        view = new TownView(scene, () => player);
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
