import { expect, test } from "vitest";
import { parseOthersVitals, parseVitals, showVitals, toBarLevels } from "../src/VitalsDisplay";

function fakeDoc() {
    const make = () => {
        const classes = new Set<string>();
        return { hidden: true, textContent: "", classes, classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); } } };
    };
    const els: Record<string, ReturnType<typeof make>> = { "hp-display": make(), "mp-display": make() };
    return { els, doc: { getElementById: (id: string) => els[id] as unknown as HTMLElement } };
}

test("HP と MP を出し、残り 30 以下で HP に印を付ける。null なら隠す", () => {
    const { els, doc } = fakeDoc();
    showVitals({ hp: 40, mp: 100 }, doc);
    expect([els["hp-display"].textContent, els["mp-display"].textContent]).toEqual(["HP 40", "MP 100"]);
    expect(els["hp-display"].hidden || els["hp-display"].classes.has("low")).toBe(false);
    showVitals({ hp: 30, mp: 0 }, doc);
    expect(els["hp-display"].classes.has("low")).toBe(true);
    showVitals(null, doc);
    expect(els["hp-display"].hidden && els["mp-display"].hidden).toBe(true);
});

test("形が違えば null", () => {
    expect(parseVitals({ hp: 90, mp: 80 })).toEqual({ hp: 90, mp: 80 });
    expect(parseVitals({ hp: "90", mp: 80 })).toBeNull();
    expect(parseVitals(null)).toBeNull();
});

test("ほかの人の一覧から、形の合う項目だけを取り出す", () => {
    const taro = { sid: "s1", hp: 90, mp: 100 };
    expect(parseOthersVitals([taro, null, { sid: 1, hp: 90, mp: 100 }, { sid: "s2", hp: "x", mp: 1 }])).toEqual([taro]);
    expect(parseOthersVitals({})).toEqual([]);
    expect(toBarLevels(taro)).toEqual({ hp: 0.9, mp: 1 });
});
