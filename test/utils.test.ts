import { describe, expect, test } from "vitest";
import { escapeHtml, formatBuildDate, formatLoginTime, formatNumber, localTimeZoneName, loginTimeTitle, unescapeHtml, unescapeNames } from "../src/utils";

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

describe("formatLoginTime", () => {
    // 現地時間で組み立てた時刻を UTC の文字列にして渡す。どのタイムゾーンの機械でも、元の現地時間に戻るはず
    const login = new Date(2027, 0, 1, 8, 23, 29);

    test("UTC の文字列を、今日なら現地時間の時刻で表示する", () => {
        const text = formatLoginTime(login.toISOString(), new Date(2027, 0, 1, 20, 0, 0));
        expect(text).toMatch(/^今日 .*8:23:29/);
        expect(text).not.toContain("Z");
    });

    test("今日でなければ、現地時間の日付も付ける", () => {
        const text = formatLoginTime(login.toISOString(), new Date(2027, 0, 2, 0, 0, 1));
        expect(text).toContain("2027");
        expect(text).toMatch(/8:23:29/);
        expect(text).not.toContain("今日");
    });

    test.each(["", undefined, "x"])("時刻でない値 (%s) は - にする", (value) => {
        expect(formatLoginTime(value)).toBe("-");
    });
});

describe("formatBuildDate", () => {
    test("UTC の文字列を、現地時間の日時で表示する", () => {
        const built = new Date(2027, 0, 1, 8, 29, 7);
        expect(formatBuildDate(built.toISOString())).toBe("2027/01/01 08:29:07");
    });

    test("時刻として読めない値は、そのまま見せる", () => {
        expect(formatBuildDate("unknown")).toBe("unknown");
        expect(formatBuildDate("2027/01/01_08:29:47")).toBe("2027/01/01 08:29:47"); // 0.1.86 までのサーバー
    });
});

describe("formatNumber", () => {
    test("3 桁ごとに , を付ける", () => {
        expect([0, 999, 1000, 754866, 1234567].map(n => formatNumber(n))).toEqual(["0", "999", "1,000", "754,866", "1,234,567"]);
    });

    test("小数点以下の桁数をそろえる", () => {
        expect(formatNumber(59.9, 2)).toBe("59.90");
        expect(formatNumber(1234.567, 1)).toBe("1,234.6");
    });
});

describe("localTimeZoneName", () => {
    const winter = new Date("2027-01-02T00:00:00Z");

    test.each([
        ["Asia/Tokyo", "JST"], ["America/New_York", "EST"], ["Europe/Paris", "CET"],
        ["Australia/Sydney", "AEDT"], ["Asia/Kolkata", "IST"], ["Europe/London", "GMT"], ["Asia/Seoul", "GMT+9"],
    ])("%s は %s", (timeZone, name) => {
        expect(localTimeZoneName(timeZone, winter)).toBe(name);
    });

    test("夏時間の間は、夏時間の名前にする", () => {
        expect(localTimeZoneName("America/New_York", new Date("2027-07-02T00:00:00Z"))).toBe("EDT");
    });

    test("見出しの {tz} を置き換え、ほかの見出しは変えない", () => {
        expect(loginTimeTitle("ログイン時刻({tz})")).toBe(`ログイン時刻(${localTimeZoneName()})`);
        expect(loginTimeTitle("表示名")).toBe("表示名");
    });
});
