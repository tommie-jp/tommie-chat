import { describe, expect, test } from "vitest";
import { escapeHtml, unescapeHtml } from "../src/utils";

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
