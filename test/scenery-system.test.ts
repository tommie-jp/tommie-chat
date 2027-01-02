import { Ray, Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SceneryHit } from "../src/SceneryPick";
import { SceneryKinds, ScenerySystem, parseScenery, type SceneryItem } from "../src/ScenerySystem";

const tree: SceneryItem = { kind: "tree", x: 10, z: -4.5, rot: 1.2, scale: 3, color: "#5fbf4a" };

describe("parseScenery", () => {
    test("看板の文の名前は、文字列のときだけ読む", () => {
        const sign = { kind: "sign", x: 1, z: 2, rot: 0, scale: 1, color: "#ffffff" };
        expect(parseScenery({ items: [{ ...sign, text: "zombie" }, { ...sign, text: 3 }] })).toEqual([{ ...sign, text: "zombie" }, sign]);
    });

    test("掲示板の名前は、文字列のときだけ読む", () => {
        const board = { kind: "board", x: 1, z: 2, rot: 0, scale: 1, color: "#ffffff", text: "文" };
        expect(parseScenery({ items: [{ ...board, name: "controls" }, { ...board, name: 3 }] })).toEqual([{ ...board, name: "controls" }, board]);
    });

    test("正しい物だけを取り出し、形が違う物は除く", () => {
        const bad = [null, { ...tree, x: "1" }, { ...tree, scale: 0 }, { ...tree, rot: null }, { ...tree, color: "red" }, { ...tree, kind: 3 }];
        expect(parseScenery({ items: [tree, ...bad] })).toEqual([tree]);
    });

    test("Nature Kit のモデルの名前は、文字列のときだけ読む", () => {
        const kit = { kind: "kit", x: 1, z: 2, rot: 0, scale: 1, color: "#ffffff" };
        expect(parseScenery({ items: [{ ...kit, model: "tent" }, { ...kit, model: 3 }] })).toEqual([{ ...kit, model: "tent" }, kit]);
    });

    test("一覧がなければ空にする", () => {
        expect(parseScenery(null)).toEqual([]);
        expect(parseScenery({ items: 1 })).toEqual([]);
    });
});

describe("ScenerySystem", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    const setup = (fetch: (worldId: number) => Promise<SceneryItem[] | null>) => {
        const models = { tree: { set: vi.fn() } };
        const fetchScenery = vi.fn(fetch);
        return { sys: new ScenerySystem(new SceneryKinds(models), fetchScenery), models, fetchScenery };
    };

    test("部屋の景色を、種類ごとにまとめて表示する", async () => {
        const { sys, models } = setup(async () => [tree, { ...tree, x: 20 }]);
        await sys.load(0);
        expect(models.tree.set).toHaveBeenLastCalledWith([tree, { ...tree, x: 20 }]);
    });

    test("光線に当たった物のうち、種類をまたいでいちばん手前の物を返す", () => {
        const hit = (distance: number) => ({ item: { ...tree }, distance, isExact: true, height: 1 });
        const [far, near] = [hit(9), hit(4)];
        const view = (found: SceneryHit | null) => ({ set: vi.fn(), pick: () => found });
        const sys = new ScenerySystem(new SceneryKinds({ a: view(far), b: view(null), c: view(near), d: { set: vi.fn() } }), async () => []);
        expect(sys.pick(new Ray(Vector3.Zero(), Vector3.Forward()))).toBe(near);
    });

    test("同じ部屋で読み直すと、出ている景色を消さずに置き直す", async () => {
        const { sys, models } = setup(async () => [tree]);
        await sys.load(0);
        models.tree.set.mockClear();
        await sys.load(0);
        expect(models.tree.set.mock.calls).toEqual([[[tree]]]); // モデルの読み込みに失敗していたら、ここでやり直せる
    });

    test("部屋にある物を、種類でサーバーの並びのまま探せる。ない部屋と、部屋を離れた後は見つからない", async () => {
        const boards = ["controls", "plaza"].map((text) => ({ ...tree, kind: "board", text }));
        const sys = new ScenerySystem({ set: vi.fn() }, async (worldId) => (worldId === 0 ? [boards[0], tree, boards[1]] : [tree]));
        expect(sys.findAll("board")).toEqual([]);
        await sys.load(0);
        expect(sys.findAll("board")).toEqual(boards);
        await sys.load(1);
        expect(sys.findAll("board")).toEqual([]);
        await sys.load(0);
        sys.clear();
        expect(sys.findAll("board")).toEqual([]);
    });

    test("出す景色が変わるたびに、その全部を知らせる。部屋を離れたら空を知らせる", async () => {
        const onItems = vi.fn();
        const sys = new ScenerySystem({ set: vi.fn() }, async () => [tree], onItems);
        await sys.load(0);
        expect(onItems).toHaveBeenLastCalledWith([tree]);
        sys.clear();
        expect(onItems).toHaveBeenLastCalledWith([]);
    });

    test("取り直しに失敗しても、出ている景色は残す", async () => {
        const { sys, models, fetchScenery } = setup(async () => [tree]);
        await sys.load(0);
        models.tree.set.mockClear();
        fetchScenery.mockResolvedValueOnce(null);
        await sys.load(0);
        expect(models.tree.set).not.toHaveBeenCalled();
    });

    test("取得中につながり直したら取り直し、切れる前の失敗には影響されない", async () => {
        let fail: (items: null) => void = () => {};
        const { sys, models, fetchScenery } = setup(async () => [tree]);
        fetchScenery.mockImplementationOnce(() => new Promise((r) => { fail = r; }));
        const cut = sys.load(0);
        const again = sys.load(0);
        fail(null);
        await Promise.all([cut, again]);
        expect(models.tree.set).toHaveBeenLastCalledWith([tree]);
    });

    test("別の部屋へ移ると前の景色をすぐ消し、遅れて届いた前の部屋の返事は使わない", async () => {
        let reply: (items: SceneryItem[]) => void = () => {};
        const { sys, models, fetchScenery } = setup(async () => []);
        fetchScenery.mockImplementationOnce(() => new Promise((r) => { reply = r; }));
        const slow = sys.load(0);
        const next = sys.load(1);
        expect(models.tree.set).toHaveBeenLastCalledWith([]);
        reply([tree]);
        await Promise.all([slow, next]);
        expect(models.tree.set).not.toHaveBeenCalledWith([tree]);
    });

    test("消したあとに届いた返事は使わない", async () => {
        const { sys, models } = setup(async () => [tree]);
        const late = sys.load(0);
        sys.clear();
        await late;
        expect(models.tree.set).toHaveBeenLastCalledWith([]);
    });

    test("知らない種類は、警告を 1 度だけ出して飛ばす", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { sys, models } = setup(async () => [{ ...tree, kind: "castle" }, tree, { ...tree, kind: "castle" }]);
        await sys.load(0);
        expect(models.tree.set).toHaveBeenLastCalledWith([tree]);
        expect(warn).toHaveBeenCalledTimes(1);
    });
});
