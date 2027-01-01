import { NullEngine, FreeCamera, Ray, Scene, Vector3, type TransformNode } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SignView } from "../src/SignView";
import type { SceneryItem } from "../src/ScenerySystem";

const sign: SceneryItem = { kind: "sign", x: 0, z: -8, rot: 0, scale: 2.6, color: "#ffffff", text: "treasure" };
const other: SceneryItem = { ...sign, x: -2, z: -5, text: "campfire" };

describe("SignView", () => {
    let engine: NullEngine;
    let scene: Scene;
    let anchor: TransformNode;
    const board = { set: vi.fn() };
    const label = { show: vi.fn(), hide: vi.fn() };
    const player = { x: 50, z: 50 };
    beforeEach(() => {
        vi.clearAllMocks();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { engine.dispose(); });

    const view = () => new SignView(scene, board, (node) => { anchor = node; return label; }, ({ text }) => `<${text}>`, () => player, ({ kind }) => (kind === "sign" ? 3 : 1));
    const walkTo = (x: number, z: number) => { Object.assign(player, { x, z }); scene.render(); };

    test("近づくと、いちばん近い看板の文を 1 枚だけ、看板の上に出す", () => {
        view().set([sign, other]);
        expect(board.set).toHaveBeenLastCalledWith([sign, other]);
        walkTo(50, 50);
        expect(label.show).not.toHaveBeenCalled();
        walkTo(0, -7);
        walkTo(0, -7.1);
        expect(label.show).toHaveBeenCalledTimes(1); // 同じ看板のうちは描き直さない
        expect(label.show.mock.lastCall![0]).toBe("<treasure>");
        expect([anchor.position.x, anchor.position.z]).toEqual([0, -8]);
        walkTo(-2, -5);
        expect(label.show.mock.lastCall![0]).toBe("<campfire>");
        expect([anchor.position.x, anchor.position.z]).toEqual([-2, -5]);
    });

    test("種類ごとの距離に入った物の中から、いちばん近い物を選ぶ", () => {
        const tree: SceneryItem = { ...sign, kind: "tree", x: 0, z: -4, text: "tree_oak" };
        view().set([sign, tree]);
        walkTo(0, -5.5); // 木のほうが近いが、木の名前が出るのは 1 マスまで
        expect(label.show.mock.lastCall![0]).toBe("<treasure>");
        walkTo(0, -4.5);
        expect(label.show.mock.lastCall![0]).toBe("<tree_oak>");
    });

    test("札を出している看板だけ、マウスを載せたときの名前を重ねないよう印を付ける", () => {
        const ray = new Ray(Vector3.Zero(), Vector3.Forward());
        const hit = { item: sign, distance: 1, isExact: true, height: 1 };
        const signs = new SignView(scene, { ...board, pick: () => hit }, () => label, ({ text }) => text!, () => player, () => 3);
        signs.set([sign]);
        walkTo(50, 50);
        expect(signs.pick(ray)).toMatchObject({ item: sign, isLabeled: false });
        walkTo(0, -7);
        expect(signs.pick(ray)).toMatchObject({ item: sign, isLabeled: true });
        expect(view().pick(ray)).toBeNull(); // 選べない物
    });

    test("文のない物には札を出さず、計算もしない", () => {
        view().set([{ ...sign, text: undefined }]);
        expect(board.set).toHaveBeenCalledTimes(1);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
    });

    test("離れると消え、部屋を移ると計算も止める", () => {
        const signs = view();
        signs.set([sign]);
        walkTo(0, -7);
        walkTo(0, 0);
        expect(label.hide).toHaveBeenCalledTimes(1);
        walkTo(0, -7);
        signs.set([]);
        expect(label.hide).toHaveBeenCalledTimes(2);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
    });
});
