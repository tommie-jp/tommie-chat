import { describe, expect, test } from "vitest";
import { escapeHtml, unescapeHtml, unescapeNames } from "../src/utils";

describe("unescapeHtml", () => {
    test("サーバー (Go の html.EscapeString) の変換を戻す", () => {
        expect(unescapeHtml("They&#39;re &lt;b&gt; &#34;A&#34; &amp; B")).toBe("They're <b> \"A\" & B");
    });

    test("利用者が打った文字参照は、1 段だけ戻してそのまま見せる", () => {
        expect(unescapeHtml("&amp;lt;")).toBe("&lt;");
    });

    test("escapeHtml と往復できる", () => {
        const s = `<img src=x onerror='alert("1")'> &amp;`;
        expect(unescapeHtml(escapeHtml(s))).toBe(s);
    });
});

describe("unescapeNames", () => {
    test("名前の項目だけを戻し、元のデータは変えない", () => {
        const src = { displayName: "Tom&#39;s", ownerName: "A &amp; B", username: "x&#39;y", count: 3 };
        expect(unescapeNames(src)).toEqual({ displayName: "Tom's", ownerName: "A & B", username: "x&#39;y", count: 3 });
        expect(src.displayName).toBe("Tom&#39;s");
    });

    test("名前がなくても落ちず、項目を増やさない", () => {
        expect(unescapeNames({ displayName: undefined, matchId: "m" })).toEqual({ displayName: undefined, matchId: "m" });
    });
});
