import { describe, expect, test } from "vitest";
import { parseGold, showGold } from "../src/GoldDisplay";

const makeElement = () => ({ textContent: "", hidden: true }) as HTMLElement;

describe("ゴールドの表示", () => {
    test("所持数を GOLD 1,234 の形で出す", () => {
        const el = makeElement();
        showGold(1234, el);
        expect(el.textContent).toBe("GOLD 1,234");
        expect(el.hidden).toBe(false);
    });

    test("0 でも出す", () => {
        const el = makeElement();
        showGold(0, el);
        expect(el.textContent).toBe("GOLD 0");
        expect(el.hidden).toBe(false);
    });

    test("ログアウトしたら (null) 隠し、前の人の所持数を残さない", () => {
        const el = makeElement();
        showGold(1234, el);
        showGold(null, el);
        expect(el.hidden).toBe(true);
        expect(el.textContent).toBe("");
    });

    test("サーバーの応答から所持数を読み、形が違えば null にする", () => {
        expect(parseGold({ gold: 0 })).toBe(0);
        expect(parseGold({ gold: 1234 })).toBe(1234);
        for (const bad of [null, {}, { gold: "1" }, { gold: -1 }, { gold: 1.5 }, { gold: NaN }]) expect(parseGold(bad)).toBeNull();
    });
});
