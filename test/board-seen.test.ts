import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const store = vi.hoisted(() => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
    vi.stubGlobal("localStorage", storage); // i18n が読み込み時にも使う
    return { saved, storage };
});

import { isBoardNew, markBoardSeen } from "../src/BoardSeen";
import { setLang } from "../src/i18n";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";
import type { SceneryItem } from "../src/ScenerySystem";

const board: SceneryItem = { kind: "board", x: 0, z: 0, rot: 0, scale: 1, color: "#ffffff", name: "plaza", text: "plaza" };

describe("見た掲示板の記録", () => {
    const original = { ja: ja["board.plaza"], en: en["board.plaza"] };
    beforeEach(() => { store.saved.clear(); setLang("ja"); });
    afterEach(() => {
        vi.restoreAllMocks();
        Object.assign(ja, { "board.plaza": original.ja });
        Object.assign(en, { "board.plaza": original.en });
    });

    test("初めてなら新しく、見た後は新しくない", () => {
        expect(isBoardNew(board)).toBe(true);
        markBoardSeen(board);
        expect(isBoardNew(board)).toBe(false);
    });

    test.each([["日本語", ja], ["英語", en]])("%sの文だけを変えても、また新しくなる", (_, messages) => {
        markBoardSeen(board);
        Object.assign(messages, { "board.plaza": "新しいお知らせ" });
        expect(isBoardNew(board)).toBe(true);
        markBoardSeen(board);
        expect(isBoardNew(board)).toBe(false);
    });

    test("言語を切り替えただけでは、新しくならない", () => {
        markBoardSeen(board);
        setLang("en");
        expect(isBoardNew(board)).toBe(false);
    });

    test("掲示板ごとに覚え、1 枚を見ても、ほかの掲示板は新しいまま", () => {
        const boards = [{ ...board, name: "controls", text: "あそびかた" }, board];
        expect(boards.find(isBoardNew)).toBe(boards[0]); // 1 回のログインで出すのは、並びの先頭から 1 枚
        markBoardSeen(boards[0]);
        expect(boards.find(isBoardNew)).toBe(boards[1]);
        markBoardSeen(boards[1]);
        expect(boards.find(isBoardNew)).toBeUndefined();
    });

    test("1 枚だけだった頃の記録も読み、見た文をもう一度は出さない", () => {
        store.saved.set("seenBoard", [original.ja, original.en].join("\n\n"));
        expect(isBoardNew(board)).toBe(false);
        expect(isBoardNew({ ...board, name: "controls", text: "あそびかた" })).toBe(true);
    });

    test("記録を保存できないブラウザでも、止まらずに警告を出す", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(store.storage, "setItem").mockImplementation(() => { throw new Error("quota"); });
        expect(() => markBoardSeen(board)).not.toThrow();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(isBoardNew(board)).toBe(true);
    });
});
