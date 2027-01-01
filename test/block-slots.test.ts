import { FreeCamera, NullEngine, Scene, Vector3, type Mesh } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GameScene } from "../src/GameScene";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う
vi.mock("../src/DebugOverlay", () => ({})); // 読み込むだけで画面に触るため

const WORLD_SIZE = 1024;

/** ブロックの描画に使う所だけを持つ GameScene。画面もサーバーも要らない */
interface BlockScene {
    blockSrcOpaque: Mesh;
    blockSrcAlpha: Mesh;
    blockSlotCountOpaque: number;
    blockSlotCountAlpha: number;
    blockFreeSlotsOpaque: number[];
    blockFreeSlotsAlpha: number[];
    blockSlotByKey: Map<number, { alpha: boolean; slot: number }>;
    chunks: Map<string, unknown>;
    aoiManager: { lastAOI: { minCX: number; minCZ: number; maxCX: number; maxCZ: number } };
    placeBlock: GameScene["placeBlock"];
    refreshBlocksForAOI: GameScene["refreshBlocksForAOI"];
}

describe("ブロックの置き場所 (スロット)", () => {
    let engine: NullEngine;
    let game: BlockScene;

    beforeEach(() => {
        engine = new NullEngine();
        const scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(0, 0, -10), scene);
        game = Object.assign(Object.create(GameScene.prototype), {
            scene,
            worldSizeOf: () => WORLD_SIZE,
            blockSlotCountOpaque: 0,
            blockSlotCountAlpha: 0,
            blockFreeSlotsOpaque: [],
            blockFreeSlotsAlpha: [],
            blockSlotByKey: new Map(),
            chunks: new Map(),
            aoiManager: { lastAOI: { minCX: 0, minCZ: 0, maxCX: 0, maxCZ: 0 } },
        }) as BlockScene;
    });
    afterEach(() => engine.dispose());

    const put = (gx: number, a = 255) => game.placeBlock(gx, 0, 1, 255, 0, 0, a);
    const remove = (gx: number) => game.placeBlock(gx, 0, 0, 0, 0, 0, 0);
    const blocksOf = (alpha: boolean) => [...game.blockSlotByKey].filter(([, info]) => info.alpha === alpha);

    /** 使っている数と空きの数を足すと、描く個数になる。置き場所は重ならず、そのブロックの位置を指す */
    const expectNoLeak = () => {
        for (const alpha of [false, true]) {
            const source = alpha ? game.blockSrcAlpha : game.blockSrcOpaque;
            const count = alpha ? game.blockSlotCountAlpha : game.blockSlotCountOpaque;
            const free = alpha ? game.blockFreeSlotsAlpha : game.blockFreeSlotsOpaque;
            const used = blocksOf(alpha);
            expect(used.length + free.length).toBe(count);
            expect(source.thinInstanceCount).toBe(count);
            expect(source.isVisible).toBe(count > 0);
            const slots = [...used.map(([, info]) => info.slot), ...free].sort((a, b) => a - b);
            expect(slots).toEqual(Array.from({ length: count }, (_, i) => i));
            if (count === 0) continue;
            const matrices = source.thinInstanceGetWorldMatrices();
            for (const [key, { slot }] of used) {
                expect(matrices[slot].getTranslation().x).toBe(Math.floor(key / WORLD_SIZE) - WORLD_SIZE / 2 + 0.5);
            }
        }
    };

    test.each([["不透明", 255], ["半透明", 128]])("最後の 1 個 (%s) を消すと、描く個数が 0 に戻る", (_name, a) => {
        put(3, a);
        remove(3);
        expect(game.blockSlotCountOpaque).toBe(0);
        expect(game.blockSlotCountAlpha).toBe(0);
        expectNoLeak();
    });

    test("半分を消して詰め直しても、消した分の置き場所が残らない", () => {
        for (let gx = 0; gx < 8; gx++) put(gx);
        for (let gx = 0; gx < 8; gx++) {
            remove(gx);
            expectNoLeak();
        }
        expect(game.blockSlotCountOpaque).toBe(0);
    });

    test("色の塗り替えと、不透明から半透明への置き換えでも、置き場所が残らない", () => {
        put(1);
        put(2);
        put(1);
        expectNoLeak();
        put(1, 128);
        put(2, 128);
        expectNoLeak();
        expect(game.blockSlotCountOpaque).toBe(0);
        expect(game.blockSlotCountAlpha).toBe(2);
    });

    test("見える範囲の外へ出たブロックも、全部片付く", () => {
        for (let gx = 0; gx < 5; gx++) put(gx);
        game.aoiManager.lastAOI = { minCX: 10, minCZ: 10, maxCX: 11, maxCZ: 11 };
        game.refreshBlocksForAOI();
        expect(game.blockSlotByKey.size).toBe(0);
        expect(game.blockSlotCountOpaque).toBe(0);
        expectNoLeak();
    });
});
