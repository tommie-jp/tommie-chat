import { FreeCamera, NullEngine, Scene, Vector3, VertexBuffer, type Mesh } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { CampfireFlame } from "../src/CampfireFlame";
import type { SceneryItem } from "../src/ScenerySystem";

const fire: SceneryItem = { kind: "campfire", x: -6, z: -7, rot: 0, scale: 2, color: "#ff8a2a" };

describe("CampfireFlame", () => {
    let engine: NullEngine;
    let scene: Scene;
    let flame: CampfireFlame;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
        flame = new CampfireFlame(scene);
    });
    afterEach(() => { engine.dispose(); });

    const mesh = () => scene.getMeshByName("campfireFlame") as Mesh;
    const points = () => {
        const p = mesh().getVerticesData(VertexBuffer.PositionKind)!;
        return Array.from({ length: p.length / 3 }, (_, i) => ({ x: p[i * 3], y: p[i * 3 + 1], z: p[i * 3 + 2] }));
    };

    test("火がないうちは何も作らず、いくつあっても 1 つのメッシュで描く", () => {
        flame.set([]);
        expect(scene.meshes).toHaveLength(0);
        flame.set([fire, { ...fire, x: 5 }]);
        expect(scene.meshes).toHaveLength(1);
        const xs = points().map((p) => p.x);
        expect(Math.min(...xs)).toBeCloseTo(-6, 0);
        expect(Math.max(...xs)).toBeCloseTo(5, 0);
        expect(mesh().isPickable).toBe(false);
    });

    test("根元は動かず、上へ行くほど横に大きくゆれる", () => {
        flame.set([fire]);
        const reach = new Map<number, number>();
        flame.sway(0);
        const first = points();
        for (let sec = 0.1; sec < 4; sec += 0.1) {
            flame.sway(sec);
            points().forEach((p, i) => {
                reach.set(i, Math.max(reach.get(i) ?? 0, Math.hypot(p.x - first[i].x, p.z - first[i].z)));
            });
        }
        const top = Math.max(...first.map((p) => p.y));
        const moved = (isHit: (y: number) => boolean) => Math.max(...first.flatMap((p, i) => (isHit(p.y) ? [reach.get(i)!] : [])));
        expect(moved((y) => y === 0)).toBe(0);
        expect(moved((y) => y > top * 0.9)).toBeGreaterThan(0.1);
        expect(moved((y) => y > top * 0.9)).toBeLessThan(0.6); // 石の輪の外まで倒れない
    });

    test("少し透けていて、先のほうがより薄い", () => {
        flame.set([fire]);
        const colors = mesh().getVerticesData(VertexBuffer.ColorKind)!;
        const alphaAt = (isHit: (y: number) => boolean) => points().flatMap((p, i) => (isHit(p.y) ? [colors[i * 4 + 3]] : []));
        const top = Math.max(...points().map((p) => p.y));
        const [root, tip] = [Math.min(...alphaAt((y) => y === 0)), Math.max(...alphaAt((y) => y === top))];
        expect(root).toBeLessThan(1);
        expect(tip).toBeLessThan(root);
        expect(tip).toBeGreaterThan(0.3);
        expect(mesh().hasVertexAlpha).toBe(true);
    });

    test("火がなくなったら消え、また置くと出る", () => {
        flame.set([fire]);
        flame.set([]);
        expect(mesh()?.isEnabled() ?? false).toBe(false);
        flame.set([fire, fire]);
        expect(mesh().isEnabled()).toBe(true);
        expect(scene.meshes).toHaveLength(1);
    });
});
