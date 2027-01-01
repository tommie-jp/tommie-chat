import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { setLang } from "../src/i18n";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";
import { boardText, nearbyText, sceneryName } from "../src/SceneryName";
import type { SceneryItem } from "../src/ScenerySystem";

const touch = vi.hoisted(() => {
    vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} }); // i18n が読み込み時に使う
    const query = { matches: false };
    vi.stubGlobal("matchMedia", () => query);
    return query;
});

const go = readFileSync("nakama/go_src/scenery.go", "utf8");
const item = (kind: string, more: Partial<SceneryItem> = {}): SceneryItem => ({ kind, x: 0, z: 0, rot: 0, scale: 1, color: "#ffffff", ...more });

describe("sceneryName", () => {
    afterEach(() => setLang("ja"));

    test("サーバーが置くすべての種類に、日本語と英語の名前がある", () => {
        const kinds = new Set([...go.matchAll(/Kind: "(\w+)"/g)].map(([, kind]) => kind).filter((kind) => kind !== "item" && kind !== "kit"));
        const models = new Set([...go.matchAll(/Kind: "(?:item|kit)", Model: "(\w+)"/g)].map(([, model]) => model));
        expect(kinds.size).toBeGreaterThanOrEqual(11);
        expect(models.size).toBeGreaterThanOrEqual(11);
        const palms = [...readFileSync("nakama/go_src/scenery_palms.go", "utf8").matchAll(/"(tree_palm\w*)"/g)].map(([, model]) => model);
        expect(palms).toHaveLength(6);
        for (const name of [...kinds, ...models, ...palms]) {
            expect(ja, name).toHaveProperty([`scenery.${name}`]);
            expect(en, name).toHaveProperty([`scenery.${name}`]);
        }
    });

    test("RPG の地図に置く物と看板にも、日本語と英語の名前がある", () => {
        const places = readFileSync("nakama/go_src/rpg_map_places.go", "utf8");
        const trees = new Set([...places.matchAll(/(?:rpgFieldTrees|rpgForestTrees) = \[\]string\{(.*)\}/g)].flatMap(([, list]) => [...list.matchAll(/"(\w+)"/g)].map(([, name]) => name)));
        const kitNames = new Set([...places.matchAll(/"((?:\w+_\w+|canoe))"/g)].map(([, name]) => name).filter((name) => !trees.has(name)));
        const signs = [...places.matchAll(/signAt\("(\w+)"/g)].map(([, text]) => text);
        expect(trees.size).toBe(9);
        expect(kitNames.size).toBeGreaterThanOrEqual(30);
        expect(signs).toHaveLength(10);
        for (const messages of [ja, en]) {
            for (const name of kitNames) expect(messages, name).toHaveProperty([`scenery.${name}`]);
            for (const text of signs) expect(messages, text).toHaveProperty([`sign.${text}`]);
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

    test("近づくと、看板は今の言語の文を、見本はモデルの名前を出す", () => {
        setLang("ja");
        expect(nearbyText(item("sign", { text: "campfire" }))).toBe("焚き火でひと休みどうぞ");
        expect(nearbyText(item("campfire", { text: "campfire" }))).toBe("campfire"); // 看板の文と同じ名前でも、モデルの名前
        expect(nearbyText(item("sign", { text: "sign" }))).toBe("sign"); // 看板のモデルの見本
        const signs = [go, readFileSync("nakama/go_src/scenery_kit.go", "utf8")].flatMap((src) =>
            [...src.matchAll(/Kind: "sign".*Text: "(\w+)"|fairSection\("(\w+)"/g)].map(([, text, section]) => text ?? section));
        expect(signs).toHaveLength(6);
        for (const text of signs) for (const messages of [ja, en]) expect(messages, text).toHaveProperty([`sign.${text}`]);
    });

    test("掲示板には、日本語と英語の文と名前がある", () => {
        const places = readFileSync("nakama/go_src/rpg_map_places.go", "utf8");
        const boards = [...places.matchAll(/boardAt\("(\w+)"/g)].map(([, name]) => name);
        expect(boards).toEqual(["controls", "plaza"]);
        for (const messages of [ja, en]) {
            for (const name of boards) expect(messages, name).toHaveProperty([`board.${name}`]);
            expect(messages).toHaveProperty(["scenery.board"]);
        }
        setLang("ja");
        expect(boardText(item("board", { name: "plaza", text: "plaza" }))).toContain("開発中");
        expect(sceneryName(item("board", { text: "plaza" }))).toContain("掲示板");
    });

    test("知らない名前の掲示板には、サーバーの文を書く。サーバーは、古い画面でも読める文を送る", () => {
        expect(boardText(item("board", { name: "unknown", text: "お知らせ\n本文" }))).toBe("お知らせ\n本文");
        const places = readFileSync("nakama/go_src/rpg_map_places.go", "utf8");
        const texts = Object.fromEntries([...places.matchAll(/boardAt\("(\w+)", ("[^"]*")/g)].map(([, name, text]) => [name, JSON.parse(text) as string]));
        expect(texts).toEqual({ controls: ja["board.controls"], plaza: "plaza" }); // plaza は、どの版の画面も知っている名前
    });

    test("操作の掲示板は、PC ではマウス、スマホでは指の操作を書く。ほかの掲示板は同じ文", () => {
        const [controls, plaza] = ["controls", "plaza"].map((name) => item("board", { name }));
        const plazaText = boardText(plaza);
        expect(boardText(controls)).toContain("クリック");
        touch.matches = true;
        try {
            expect(boardText(controls)).toContain("タップ");
            expect(boardText(controls)).not.toContain("クリック");
            expect(boardText(plaza)).toBe(plazaText);
        } finally {
            touch.matches = false;
        }
    });

    test("町の建物と小物には、役割が分かる日本語と英語の名前がある", () => {
        const town = [...readFileSync("nakama/go_src/scenery_town_models.go", "utf8").matchAll(/\{"(\w+)", -/g)].map(([, name]) => name);
        expect(town).toHaveLength(20);
        for (const name of town) for (const messages of [ja, en]) expect(messages, name).toHaveProperty([`scenery.${name}`]);
        for (const messages of [ja, en]) expect(messages).toHaveProperty(["sign.townModels"]);
        setLang("ja");
        expect(sceneryName(item("town", { model: "barracks" }))).toBe("ギルド");
        expect(sceneryName(item("town", { model: "castle", text: "castle" }))).toBe("castle"); // 見本市
    });

    test("桜色の木は桜と呼ぶ", () => {
        setLang("ja");
        const blossom = go.match(/blossomColor = "(#\w+)"/)![1];
        expect(sceneryName(item("tree", { color: blossom }))).toBe("桜");
        expect(sceneryName(item("tree", { color: "#5fbf4a" }))).toBe("木");
        expect(sceneryName(item("tree", { model: "tree_detailed", color: blossom }))).toBe("桜");
        expect(sceneryName(item("tree", { model: "tree_pineTallA" }))).toBe("木");
        expect(sceneryName(item("tree", { model: "tree_palmBend" }))).toBe("パームツリー");
    });

    test("Nature Kit の見本と、名前を決めていない物は、モデルか種類の名前のまま出す", () => {
        expect(sceneryName(item("kit", { model: "tree_fat" }))).toBe("tree_fat");
        expect(sceneryName(item("kit", { model: "statue_obelisk", text: "statue_obelisk" }))).toBe("statue_obelisk"); // 見本市
        expect(sceneryName(item("tree", { text: "tree_oak" }))).toBe("tree_oak");
        expect(sceneryName(item("sign", { text: "treasure" }))).toBe("看板"); // 看板の text は、文の名前
        expect(sceneryName(item("item", { model: "crown" }))).toBe("crown");
        expect(sceneryName(item("spaceship"))).toBe("spaceship");
    });
});
