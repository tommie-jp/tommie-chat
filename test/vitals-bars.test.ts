import { FreeCamera, NullEngine, Scene, Vector3, type Mesh } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { VitalsBars, type BarAnchor } from "../src/VitalsBars";

describe("VitalsBars", () => {
    let engine: NullEngine;
    let scene: Scene;
    let bars: VitalsBars;
    let mesh: Mesh;
    let people: Record<string, BarAnchor | null>;
    const setBarRow = vi.fn();
    beforeEach(() => {
        setBarRow.mockClear();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene).setTarget(new Vector3(0, 0, 10));
        people = { taro: { x: 0, y: 2, z: 10, drop: 0.1 }, hanako: { x: 3, y: 2, z: 10, drop: 0.1 } };
        bars = new VitalsBars(scene, [{ get ids() { return Object.keys(people); }, barAnchorOf: (id) => people[id], setBarRow }]);
        mesh = scene.getMeshByName("vitalsBars") as Mesh;
    });
    afterEach(() => engine.dispose());

    /** 描いた四角の中心と幅 */
    const rects = () => {
        const m = mesh.thinInstanceCount ? mesh.thinInstanceGetWorldMatrices() : [];
        return m.slice(0, mesh.thinInstanceCount).map(({ m: v }) => ({ x: v[12], y: v[13], z: v[14], width: v[0], height: v[5] }));
    };
    const settle = () => bars.update(10, 0);

    test("ふだんは減っている人にだけ出し、名札の場所を空ける", () => {
        settle();
        expect(mesh.isVisible).toBe(false);
        bars.set("taro", { hp: 0.5, mp: 1 });
        settle();
        expect(rects()).toHaveLength(3); // 地の板、HP、MP
        expect(setBarRow).toHaveBeenCalledWith("taro", true);
        expect(setBarRow).not.toHaveBeenCalledWith("hanako", true);
    });

    test("HP の棒は左の端をそろえて縮み、名札の下に出る", () => {
        bars.set("taro", { hp: 0.5, mp: 1 });
        settle();
        const [plate, hp, mp] = rects();
        expect(hp.width).toBeCloseTo(0.5);
        expect(hp.x - hp.width / 2).toBeCloseTo(mp.x - mp.width / 2);
        expect(plate.y + plate.height / 2).toBeCloseTo(1.9);
        expect(mp.y).toBeLessThan(hp.y);
        expect(plate.z).toBeGreaterThan(hp.z); // 板は棒の奥
    });

    test("MP が空なら MP の棒を描かず、MP のない相手なら板も低い", () => {
        bars.set("taro", { hp: 1, mp: 0 });
        bars.set("hanako", { hp: 0.5, mp: null });
        settle();
        const [taroPlate, , hanakoPlate, ...rest] = rects();
        expect(rest).toHaveLength(1);
        expect(hanakoPlate.height).toBeLessThan(taroPlate.height);
    });

    test("常に出すなら、何も届いていない人にも満タンで出す。隠れている人には出さない", () => {
        bars.isAlways = true;
        people.hanako = null;
        settle();
        expect(rects().map(({ width }) => width)).toEqual([1.05, 1, 1].map((w) => expect.closeTo(w)));
    });

    test("部屋を移ったら、自分のほかは満タンの扱いに戻す", () => {
        bars.set("taro", { hp: 0.5, mp: 1 });
        bars.set("hanako", { hp: 0.5, mp: 1 });
        bars.keepOnly("taro");
        settle();
        expect(rects()).toHaveLength(3);
    });

    test("大勢に出しても、1 つのメッシュのまま", () => {
        people = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`p${i}`, { x: i, y: 2, z: 10, drop: 0.1 }]));
        bars.isAlways = true;
        settle();
        const all = rects();
        expect(all).toHaveLength(900);
        expect([all[0].x, all[897].x]).toEqual([0, 299].map((x) => expect.closeTo(x)));
        expect(scene.meshes).toHaveLength(1);
    });
});
