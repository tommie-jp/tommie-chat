import { describe, expect, test, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

import { roomCreateFailureText } from "../src/RoomLimits";

describe("roomCreateFailureText", () => {
    test("1 人の上限で断られたら、持てる数を入れて知らせる", () => {
        expect(roomCreateFailureText({ code: 7, message: "room limit per user: 3" }))
            .toBe("作れる部屋は 3 個までです。使っていない部屋を消してください。");
        expect(roomCreateFailureText({ code: 7, message: "room limit per user: 10" })).toContain("10 個まで");
    });

    test("サーバー全体の上限と、続けて作りすぎは、それぞれの文で知らせる", () => {
        expect(roomCreateFailureText({ code: 7, message: "room limit: 300" })).toBe("部屋の数が上限に達しています。今は作れません。");
        expect(roomCreateFailureText({ code: 7, message: "rate limit exceeded" })).toBe("部屋を続けて作りすぎです。少し待ってから、やり直してください。");
    });

    test("ほかの理由は、作れなかったことだけを知らせる", () => {
        for (const error of [null, undefined, "room limit per user: 3", { message: 1 }, new Error("no socket"), { code: 7, message: "name must be 1-30 characters" }]) {
            expect(roomCreateFailureText(error)).toBe("部屋を作れませんでした。");
        }
    });
});
