import { NullEngine, Scene, type StandardMaterial } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GroundEditor } from "../src/GroundEditor";
import { GROUND_FILL_MAX_TILES, type GroundKindName } from "../src/GroundTiles";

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
        const fill = vi.fn();
        const undoLast = vi.fn();
        const size = { tile: tileSize, room: roomSize };
        const editor = new GroundEditor(scene, HEIGHT, () => size.tile, () => size.room, place, fill, undoLast);
        const cursor = () => scene.getMeshByName("groundEditCursor");
        /** 枠の色 (#rrggbb) */
        const color = () => (cursor()!.material as StandardMaterial).emissiveColor.toHexString().toLowerCase();
        return { editor, place, fill, undoLast, size, cursor, color };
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

    test("四角で敷くときは、1 回目のタップで角を決め、2 回目のタップで四角を頼む", () => {
        const { editor, place, fill } = setup();
        expect(editor.isAreaMode).toBe(false);
        editor.setAreaMode(true);
        editor.start("river");
        editor.tap({ x: 1, z: 1 }); // タイル (0, 0)
        expect(editor.areaAnchor).toEqual({ x: 0, z: 0 });
        expect([place.mock.calls.length, fill.mock.calls.length]).toEqual([0, 0]);

        editor.tap({ x: -5, z: 9 }); // タイル (-2, 2)
        expect(fill.mock.calls).toEqual([[{ x: 0, z: 0 }, { x: -2, z: 2 }, "river"]]);
        expect(editor.areaAnchor).toBeNull();

        // 続けて次の四角を敷ける。同じ所を 2 回タップすれば 1 枚
        editor.start("erase");
        editor.tap({ x: 13, z: 13 });
        editor.tap({ x: 13, z: 13 });
        expect(fill.mock.calls[1]).toEqual([{ x: 3, z: 3 }, { x: 3, z: 3 }, "erase"]);
        expect(place).not.toHaveBeenCalled();
    });

    test("角を決めた直後に、同じ所を続けて速くタップしても、その 1 枚を敷かない", () => {
        const { editor, fill } = setup();
        editor.setAreaMode(true);
        editor.start("erase");
        editor.tap({ x: 1, z: 1 });
        editor.tap({ x: 2, z: 2 }, true); // 指がはねた 2 回目 (同じタイル)。角は決まったまま
        expect(fill).not.toHaveBeenCalled();
        expect(editor.areaAnchor).toEqual({ x: 0, z: 0 });

        editor.tap({ x: 9, z: 1 }, true); // 別の所なら、速く続けても 2 つ目の角
        expect(fill.mock.calls).toEqual([[{ x: 0, z: 0 }, { x: 2, z: 0 }, "erase"]]);

        editor.tap({ x: 1, z: 1 }, true); // 敷いた直後の速いタップは、次の 1 つ目の角
        expect(editor.areaAnchor).toEqual({ x: 0, z: 0 });
        editor.tap({ x: 1, z: 1 }); // 間を空けた 2 回目は、1 枚の四角
        expect(fill.mock.calls[1]).toEqual([{ x: 0, z: 0 }, { x: 0, z: 0 }, "erase"]);
    });

    test("四角で敷くときも、部屋の外のタップは角にしない", () => {
        const { editor, fill } = setup(32);
        editor.setAreaMode(true);
        editor.start("path");
        editor.tap({ x: 99, z: 0 });
        expect(editor.areaAnchor).toBeNull();
        editor.tap({ x: 1, z: 1 });
        editor.tap(null); // 2 つ目の角が地面の外なら、1 つ目を持ったまま待つ
        editor.tap({ x: 99, z: 0 });
        expect(editor.areaAnchor).toEqual({ x: 0, z: 0 });
        expect(fill).not.toHaveBeenCalled();
    });

    test("角を決めると、そこからマウスの下までの四角に枠を出す", () => {
        const { editor, cursor } = setup();
        editor.setAreaMode(true);
        editor.start("path");
        editor.hover({ x: 1, z: 1 });
        const mesh = cursor()!;
        expect([mesh.scaling.x, mesh.scaling.z]).toEqual([1, 1]); // 角を決める前は 1 枚分

        editor.tap({ x: 1, z: 1 }); // タッチの画面はマウスが動かないので、タップした所に 1 枚分の枠を出す
        expect([mesh.isEnabled(), mesh.position.x, mesh.position.z, mesh.scaling.x, mesh.scaling.z]).toEqual([true, 2, 2, 1, 1]);

        editor.hover({ x: 9, z: -1 }); // タイル (2, -1)。四角は x が 0〜2、z が -1〜0
        expect([mesh.position.x, mesh.position.y, mesh.position.z]).toEqual([6, HEIGHT, 0]);
        expect([mesh.scaling.x, mesh.scaling.z]).toEqual([3, 2]);

        editor.hover(null); // 地面の外へ出たら、決めた角だけを見せる
        expect([mesh.isEnabled(), mesh.position.x, mesh.position.z, mesh.scaling.x, mesh.scaling.z]).toEqual([true, 2, 2, 1, 1]);

        editor.hover({ x: 9, z: -1 });
        editor.tap({ x: 9, z: -1 }); // 敷いた後は、また 1 枚分
        expect([mesh.position.x, mesh.position.z, mesh.scaling.x, mesh.scaling.z]).toEqual([10, -2, 1, 1]);
    });

    test("広すぎる四角は頼まず、枠の色で知らせる", () => {
        const { editor, fill, color } = setup(256); // 64 枚四方。位置は -32〜31
        editor.setAreaMode(true);
        editor.start("path");
        editor.tap({ x: -128, z: -128 }); // タイル (-32, -32)
        editor.hover({ x: -1, z: -1 }); // (-1, -1) まで。32×32 枚でちょうど上限
        expect(GROUND_FILL_MAX_TILES).toBe(32 * 32);
        const pathColor = color();
        editor.hover({ x: 1, z: -1 }); // (0, -1) まで。33×32 枚
        const tooLargeColor = color();
        expect(tooLargeColor).not.toBe(pathColor);
        editor.tap({ x: 1, z: -1 });
        expect(fill).not.toHaveBeenCalled();
        expect(editor.areaAnchor).toEqual({ x: -32, z: -32 }); // 角は持ったまま。狭め直せる
        editor.start("river"); // 種類を選び直しても、敷けない四角の色のまま (タッチの画面は、次にマウスが動くことがない)
        expect(color()).toBe(tooLargeColor);
        editor.start("path");

        editor.hover({ x: -1, z: -1 });
        expect(color()).toBe(pathColor);
        editor.tap({ x: -1, z: -1 });
        expect(fill.mock.calls).toEqual([[{ x: -32, z: -32 }, { x: -1, z: -1 }, "path"]]);
    });

    test("決めた角は、取り消し・四角をやめる・編集をやめる、で忘れる", () => {
        const { editor, fill, place } = setup();
        editor.setAreaMode(true);
        editor.start("path");
        expect(editor.cancelArea()).toBe(false); // 角がなければ何もしない
        const forgets = [() => editor.cancelArea(), () => editor.setAreaMode(false), () => editor.stop()];
        for (const forget of forgets) {
            editor.setAreaMode(true);
            editor.start("path");
            editor.tap({ x: 1, z: 1 });
            expect(editor.areaAnchor).not.toBeNull();
            forget();
            expect(editor.areaAnchor).toBeNull();
        }
        // 種類を選び直しても、角は残る (道で角を決めてから、川に変えられる)
        editor.setAreaMode(true);
        editor.start("path");
        editor.tap({ x: 1, z: 1 });
        editor.start("river");
        editor.tap({ x: 5, z: 1 });
        expect(fill.mock.calls).toEqual([[{ x: 0, z: 0 }, { x: 1, z: 0 }, "river"]]);

        // 四角をやめた後は、1 枚ずつに戻る
        editor.setAreaMode(false);
        editor.tap({ x: 1, z: 1 });
        expect(place.mock.calls).toEqual([[0, 0, "river"]]);
    });

    test("四角で敷くかどうかを切り替えたら知らせる。編集をやめても、切り替えは残る", () => {
        const { editor } = setup();
        const seen: string[] = [];
        editor.listen((kind) => seen.push(`${kind} ${editor.isAreaMode}`));
        editor.start("path");
        editor.setAreaMode(true);
        editor.setAreaMode(true);
        editor.stop();
        editor.start("river");
        expect(seen).toEqual(["path false", "path true", "null true", "river true"]);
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

    test("元に戻すのは、編集中で、戻せる変更があるときだけ頼む", () => {
        const { editor, undoLast } = setup();
        editor.setCanUndo(true);
        editor.undo(); // 編集を始める前
        expect(undoLast).not.toHaveBeenCalled();

        editor.start("path");
        editor.undo();
        editor.undo(); // 続けて押したら、その回数だけ頼む
        expect(undoLast).toHaveBeenCalledTimes(2);

        editor.setCanUndo(false);
        editor.undo();
        expect(undoLast).toHaveBeenCalledTimes(2);
    });

    test("戻せる変更があるかどうかが変わったら知らせる。編集をやめても、覚えている", () => {
        const { editor } = setup();
        const seen: boolean[] = [];
        editor.listen(() => seen.push(editor.canUndo));
        expect(editor.canUndo).toBe(false);
        editor.setCanUndo(true);
        editor.setCanUndo(true); // 変わらなければ、知らせない
        editor.setCanUndo(false);
        expect(seen).toEqual([true, false]);

        editor.setCanUndo(true);
        editor.start("path");
        editor.stop();
        expect(editor.canUndo).toBe(true);
    });
});

describe("GroundEditUI", () => {
    /** 画面の部品の代わり。使う項目だけを持つ */
    const element = (dataset: Record<string, string> = {}) => {
        const handlers: Record<string, () => void> = {};
        const classes = new Set<string>();
        return {
            style: { display: "none" }, textContent: "", title: "", ariaLabel: "", ariaPressed: "", disabled: false, dataset,
            classList: { toggle: (name: string, isOn: boolean) => { if (isOn) classes.add(name); else classes.delete(name); } },
            addEventListener: (type: string, fn: () => void) => { handlers[type] = fn; },
            click: () => handlers.click(),
            isSelected: () => classes.has("selected"),
        };
    };
    const page = () => {
        const menuItem = element();
        const mobileButton = element();
        const bar = element();
        const close = element();
        const area = element();
        const undo = element();
        const buttons = (["path", "river", "erase"] as const).map((kind) => element({ groundKind: kind }));
        type KeyEvent = { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; repeat?: boolean; target?: unknown; preventDefault?: () => void };
        const keyHandlers: { type: string; fn: (e: KeyEvent) => void }[] = [];
        const send = (type: string, e: KeyEvent) => keyHandlers.filter((handler) => handler.type === type).forEach(({ fn }) => fn(e));
        vi.stubGlobal("document", {
            getElementById: (id: string) => ({
                "menu-ground-edit": menuItem, "ground-edit-btn": mobileButton, "ground-edit-bar": bar,
                "ground-edit-close": close, "ground-edit-area": area, "ground-edit-undo": undo,
            })[id] ?? null,
            querySelectorAll: () => buttons,
        });
        vi.stubGlobal("window", { addEventListener: (type: string, fn: (e: KeyEvent) => void) => keyHandlers.push({ type, fn }) });
        return {
            menuItem, mobileButton, bar, close, area, undo, buttons,
            /** キーを離した */
            pressKey: (key: string) => send("keyup", { key }),
            /** キーを押した。既定の動きを止めたら true */
            pressKeyDown: (e: KeyEvent) => {
                const preventDefault = vi.fn();
                send("keydown", { preventDefault, ...e });
                return preventDefault.mock.calls.length > 0;
            },
        };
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
        const undoLast = vi.fn();
        const editor = new GroundEditor(new Scene(engine), HEIGHT, () => SIZE, () => 32, vi.fn(), vi.fn(), undoLast);
        return { ...parts, editor, undoLast, ui: new GroundEditUI(editor) };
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

    test("スマホのボタンは、編集できる人にだけ出す", async () => {
        const { mobileButton, ui } = await setup();
        expect(mobileButton.style.display).toBe("none");
        ui.setCanEdit(true);
        expect(mobileButton.style.display).toBe(""); // PC で隠すのは CSS
        ui.setCanEdit(false);
        expect(mobileButton.style.display).toBe("none");
    });

    test("スマホのボタンを押すたびに、編集を始めたりやめたりする", async () => {
        const { mobileButton, menuItem, bar, close, editor, ui } = await setup();
        ui.setCanEdit(true);
        const state = () => [editor.currentKind, bar.style.display, mobileButton.isSelected(), mobileButton.ariaPressed];
        expect(state()).toEqual([null, "none", false, "false"]);
        mobileButton.click();
        expect(state()).toEqual(["path", "flex", true, "true"]);
        mobileButton.click();
        expect(state()).toEqual([null, "none", false, "false"]);

        // ほかの入口で始めたりやめたりしても、印が合う
        menuItem.click();
        expect(state()).toEqual(["path", "flex", true, "true"]);
        close.click();
        expect(state()).toEqual([null, "none", false, "false"]);
    });

    test("「四角」を押すたびに、四角で敷くかどうかが切り替わる", async () => {
        const { area, editor, ui } = await setup();
        ui.setCanEdit(true);
        editor.start("path");
        expect([area.isSelected(), area.title]).toEqual([false, "四角で敷く（角を 2 回タップ）"]);
        area.click();
        expect([editor.isAreaMode, area.isSelected()]).toEqual([true, true]);
        area.click();
        expect([editor.isAreaMode, area.isSelected()]).toEqual([false, false]);
    });

    test("角を決めた後の ESC は、角だけを取り消す。もう一度押すと、編集をやめる", async () => {
        const { area, editor, ui, pressKey } = await setup();
        ui.setCanEdit(true);
        editor.start("path");
        area.click();
        editor.tap({ x: 1, z: 1 });
        pressKey("Escape");
        expect([editor.isOn, editor.areaAnchor]).toEqual([true, null]);
        pressKey("Escape");
        expect(editor.isOn).toBe(false);
    });

    test("「元に戻す」は、戻せる変更があるときだけ押せる。押すと、直前の変更を戻すよう頼む", async () => {
        const { undo, editor, undoLast, ui } = await setup();
        ui.setCanEdit(true);
        editor.start("path");
        expect([undo.disabled, undo.title]).toEqual([true, "元に戻す（Ctrl+Z）"]);

        editor.setCanUndo(true);
        expect(undo.disabled).toBe(false);
        undo.click();
        expect(undoLast).toHaveBeenCalledTimes(1);

        editor.setCanUndo(false);
        expect(undo.disabled).toBe(true);
    });

    test("編集中は、Ctrl+Z と Cmd+Z で元に戻す。文字を入力している間と、編集していない間は何もしない", async () => {
        const { editor, undoLast, ui, pressKeyDown } = await setup();
        ui.setCanEdit(true);
        editor.setCanUndo(true);
        expect(pressKeyDown({ key: "z", ctrlKey: true })).toBe(false); // 編集を始める前
        expect(undoLast).not.toHaveBeenCalled();

        editor.start("path");
        expect(pressKeyDown({ key: "z", ctrlKey: true })).toBe(true);
        expect(pressKeyDown({ key: "Z", metaKey: true })).toBe(true);
        expect(undoLast).toHaveBeenCalledTimes(2);

        // Z だけ、Ctrl+Shift+Z (やり直し)、ほかのキー
        for (const e of [{ key: "z" }, { key: "z", ctrlKey: true, shiftKey: true }, { key: "y", ctrlKey: true }]) expect(pressKeyDown(e)).toBe(false);
        // チャットの入力欄では、入力欄の「元に戻す」に任せる
        for (const target of [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "DIV", isContentEditable: true }]) {
            expect(pressKeyDown({ key: "z", ctrlKey: true, target })).toBe(false);
        }
        expect(undoLast).toHaveBeenCalledTimes(2);
        expect(pressKeyDown({ key: "z", ctrlKey: true, target: { tagName: "CANVAS" } })).toBe(true);
        expect(undoLast).toHaveBeenCalledTimes(3);

        // 押しっぱなしで続けて届く分は、戻さない (1 回のつもりが、全部戻ってしまう)。ブラウザの「元に戻す」は止めておく
        expect(pressKeyDown({ key: "z", ctrlKey: true, repeat: true })).toBe(true);
        expect(undoLast).toHaveBeenCalledTimes(3);
    });
});
