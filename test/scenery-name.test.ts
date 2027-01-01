import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { setLang } from "../src/i18n";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";
import { sceneryName } from "../src/SceneryName";
import type { SceneryItem } from "../src/ScenerySystem";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

const go = readFileSync("nakama/go_src/scenery.go", "utf8");
const item = (kind: string, more: Partial<SceneryItem> = {}): SceneryItem => ({ kind, x: 0, z: 0, rot: 0, scale: 1, color: "#ffffff", ...more });

describe("sceneryName", () => {
    afterEach(() => setLang("ja"));

    test("サーバーが置くすべての種類に、日本語と英語の名前がある", () => {
        const kinds = new Set([...go.matchAll(/Kind: "(\w+)"/g)].map(([, kind]) => kind).filter((kind) => kind !== "item" && kind !== "kit"));
        const models = new Set([...go.matchAll(/Kind: "(?:item|kit)", Model: "(\w+)"/g)].map(([, model]) => model));
        expect(kinds.size).toBeGreaterThanOrEqual(11);
        expect(models.size).toBeGreaterThanOrEqual(11);
        for (const name of [...kinds, ...models]) {
            expect(ja, name).toHaveProperty([`scenery.${name}`]);
            expect(en, name).toHaveProperty([`scenery.${name}`]);
        }
    });

    test("今の言語の名前を返す", () => {
        setLang("ja");
        expect(sceneryName(item("campfire"))).toBe("焚き火");
        expect(sceneryName(item("item", { model: "potion_red" }))).toBe("赤いポーション");
        expect(sceneryName(item("kit", { model: "statue_obelisk" }))).toBe("オベリスク"); // 景色として置いた物
        setLang("en");
        expect(sceneryName(item("campfire"))).toBe("Campfire");
    });

    test("桜色の木は桜と呼ぶ", () => {
        setLang("ja");
        const blossom = go.match(/blossomColor = "(#\w+)"/)![1];
        expect(sceneryName(item("tree", { color: blossom }))).toBe("桜");
        expect(sceneryName(item("tree", { color: "#5fbf4a" }))).toBe("木");
    });

    test("Nature Kit の見本と、名前を決めていない物は、モデルか種類の名前のまま出す", () => {
        expect(sceneryName(item("kit", { model: "tree_palm" }))).toBe("tree_palm");
        expect(sceneryName(item("kit", { model: "statue_obelisk", text: "statue_obelisk" }))).toBe("statue_obelisk"); // 見本市
        expect(sceneryName(item("item", { model: "crown" }))).toBe("crown");
        expect(sceneryName(item("castle"))).toBe("castle");
    });
});
