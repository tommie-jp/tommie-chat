import { NullEngine, Scene } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GroundEditor } from "../src/GroundEditor";
import type { GroundKindName } from "../src/GroundTiles";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

const SIZE = 4;
const HEIGHT = 0.045;

describe("GroundEditor", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });
    afterEach(() => engine.dispose());

    const setup = (roomSize = 32, tileSize: number | null = SIZE) => {
        const place = vi.fn();
        const size = { tile: tileSize, room: roomSize };
        const editor = new GroundEditor(scene, HEIGHT, () => size.tile, () => size.room, place);
        const cursor = () => scene.getMeshByName("groundEditCursor");
        return { editor, place, size, cursor };
    };

    test("選ぶまでは、タップしても枠を出しても何もしない", () => {
        const { editor, place, cursor } = setup();
        expect(editor.isOn).toBe(false);
        editor.hover({ x: 1, z: 1 });
        editor.tap({ x: 1, z: 1 });
        expect(cursor()).toBeNull();
        expect(place).not.toHaveBeenCalled();
    });

    test("タップした点が入るタイルを、選んだ種類に変えるよう頼む", () => {
        const { editor, place } = setup();
        editor.start("path");
        editor.tap({ x: 0.1, z: 3.9 }); // (0, 0) のタイルは、x も z も 0〜4 マス
        editor.tap({ x: -0.1, z: 4 });
        editor.start("erase");
        editor.tap({ x: -15.9, z: 15.9 });
        expect(place.mock.calls).toEqual([[0, 0, "path"], [-1, 1, "path"], [-4, 3, "erase"]]);
    });

    test("部屋の外と、地面のない所は変えない", () => {
        const { editor, place } = setup(32); // 8 枚四方。位置は -4〜3
        editor.start("river");
        for (const point of [{ x: 16, z: 0 }, { x: 0, z: -16.1 }, { x: 100, z: 100 }, null]) editor.tap(point);
        expect(place).not.toHaveBeenCalled();
        editor.tap({ x: 15.9, z: -16 });
        expect(place.mock.calls).toEqual([[3, -4, "river"]]);
    });

    test("地面を読み込む前は、変えない", () => {
        const { editor, place, size } = setup(32, null);
        editor.start("path");
        editor.tap({ x: 1, z: 1 });
        editor.hover({ x: 1, z: 1 });
        expect(place).not.toHaveBeenCalled();
        size.tile = SIZE;
        editor.tap({ x: 1, z: 1 });
        expect(place).toHaveBeenCalledTimes(1);
    });

    test("マウスの下のタイル 1 枚分に枠を出し、地面の外では隠す", () => {
        const { editor, cursor } = setup();
        editor.start("path");
        editor.hover({ x: 5, z: -1 }); // タイル (1, -1)。まん中は (6, -2)
        const mesh = cursor()!;
        expect([mesh.position.x, mesh.position.y, mesh.position.z]).toEqual([6, HEIGHT, -2]);
        const box = mesh.getBoundingInfo().boundingBox;
        expect([box.maximum.x - box.minimum.x, box.maximum.z - box.minimum.z]).toEqual([SIZE, SIZE]);
        expect([mesh.isEnabled(), mesh.isPickable]).toEqual([true, false]); // 下の地面のクリックを邪魔しない
        editor.hover(null);
        expect(mesh.isEnabled()).toBe(false);
        editor.hover({ x: 5, z: -1 });
        editor.hover({ x: 99, z: 0 });
        expect(mesh.isEnabled()).toBe(false);
        editor.hover({ x: 5, z: -1 });
        editor.stop();
        expect(mesh.isEnabled()).toBe(false);
        expect(scene.meshes.filter((m) => m.name === "groundEditCursor")).toHaveLength(1); // 使い回す
    });

    test("選んだ種類が変わるたびに知らせ、同じ物を選び直しても知らせない", () => {
        const { editor } = setup();
        const seen: (GroundKindName | null)[] = [];
        editor.listen((kind) => seen.push(kind));
        editor.start("path");
        editor.start("path");
        editor.start("river");
        editor.stop();
        editor.stop();
        expect(seen).toEqual(["path", "river", null]);
        expect(editor.currentKind).toBeNull();
    });
});

describe("GroundEditUI", () => {
    /** 画面の部品の代わり。使う項目だけを持つ */
    const element = (dataset: Record<string, string> = {}) => {
        const handlers: Record<string, () => void> = {};
        const classes = new Set<string>();
        return {
            style: { display: "none" }, textContent: "", title: "", ariaLabel: "", dataset,
            classList: { toggle: (name: string, isOn: boolean) => { if (isOn) classes.add(name); else classes.delete(name); } },
            addEventListener: (type: string, fn: () => void) => { handlers[type] = fn; },
            click: () => handlers.click(),
            isSelected: () => classes.has("selected"),
        };
    };
    const page = () => {
        const menuItem = element();
        const bar = element();
        const close = element();
        const buttons = (["path", "river", "erase"] as const).map((kind) => element({ groundKind: kind }));
        const keyHandlers: ((e: { key: string }) => void)[] = [];
        vi.stubGlobal("document", {
            getElementById: (id: string) => ({ "menu-ground-edit": menuItem, "ground-edit-bar": bar, "ground-edit-close": close })[id] ?? null,
            querySelectorAll: () => buttons,
        });
        vi.stubGlobal("window", { addEventListener: (_type: string, fn: (e: { key: string }) => void) => keyHandlers.push(fn) });
        return { menuItem, bar, close, buttons, pressKey: (key: string) => keyHandlers.forEach((fn) => fn({ key })) };
    };
    let engine: NullEngine;
    beforeEach(() => { engine = new NullEngine(); });
    afterEach(() => {
        vi.unstubAllGlobals(); // エンジンの後始末が document を探すので、偽の画面を先に外す
        vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} });
        engine.dispose();
    });

    const setup = async () => {
        const parts = page();
        const { GroundEditUI } = await import("../src/GroundEditUI");
        const editor = new GroundEditor(new Scene(engine), HEIGHT, () => SIZE, () => 32, vi.fn());
        return { ...parts, editor, ui: new GroundEditUI(editor) };
    };

    test("メニューの項目は、編集できる人にだけ出す", async () => {
        const { menuItem, ui } = await setup();
        expect(menuItem.style.display).toBe("none");
        ui.setCanEdit(true);
        expect(menuItem.style.display).toBe("");
        ui.setCanEdit(false);
        expect(menuItem.style.display).toBe("none");
    });

    test("メニューで始めると帯が出て、道を選んだ状態になる", async () => {
        const { menuItem, bar, buttons, close, editor, ui } = await setup();
        ui.setCanEdit(true);
        expect([menuItem.textContent, bar.style.display]).toEqual(["　 地面の編集", "none"]);
        menuItem.click();
        expect(editor.currentKind).toBe("path");
        expect([menuItem.textContent, bar.style.display]).toEqual(["✓ 地面の編集", "flex"]);
        expect(buttons.map((button) => button.isSelected())).toEqual([true, false, false]);
        expect(close.title).toBe("編集をやめる");

        buttons[2].click();
        expect(editor.currentKind).toBe("erase");
        expect(buttons.map((button) => button.isSelected())).toEqual([false, false, true]);
    });

    test("✕・ESC・メニュー・編集できない部屋への移動で、編集をやめる", async () => {
        const { menuItem, bar, close, editor, ui, pressKey } = await setup();
        ui.setCanEdit(true);
        const stops = [() => close.click(), () => pressKey("Escape"), () => menuItem.click(), () => ui.setCanEdit(false)];
        for (const stop of stops) {
            editor.start("river");
            expect(bar.style.display).toBe("flex");
            stop();
            expect([editor.isOn, bar.style.display, menuItem.textContent]).toEqual([false, "none", "　 地面の編集"]);
        }
        editor.start("river");
        pressKey("a");
        expect(editor.isOn).toBe(true);
    });
});
