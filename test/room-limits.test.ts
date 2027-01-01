import { describe, expect, test, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

import { parseRoomLimits, roomCreateFailureText } from "../src/RoomLimits";

const HINT = "Google で認証すると、もっと多く、もっと大きく作れます。";

describe("roomCreateFailureText", () => {
    test("1 人の上限で断られたら、持てる数を入れて知らせる", () => {
        expect(roomCreateFailureText({ code: 7, message: "room limit per user: 3" }, false))
            .toBe("作れる部屋は 3 個までです。使っていない部屋を消してください。");
        expect(roomCreateFailureText({ code: 7, message: "room limit per user: 10" }, false)).toContain("10 個まで");
    });

    test("大きさの上限で断られたら、作れる大きさを入れて知らせる", () => {
        expect(roomCreateFailureText({ code: 7, message: "room size limit: 32" }, false)).toBe("作れる部屋の大きさは 32 までです。");
    });

    test("サーバー全体の上限と、続けて作りすぎは、それぞれの文で知らせる", () => {
        expect(roomCreateFailureText({ code: 7, message: "room limit: 300" }, false)).toBe("部屋の数が上限に達しています。今は作れません。");
        expect(roomCreateFailureText({ code: 7, message: "rate limit exceeded" }, false)).toBe("部屋を続けて作りすぎです。少し待ってから、やり直してください。");
    });

    test("一般の人には、認証すれば上限が上がることを添える。待てば済む場合と、ほかの理由には添えない", () => {
        expect(roomCreateFailureText({ message: "room limit per user: 1" }, true)).toBe(`作れる部屋は 1 個までです。使っていない部屋を消してください。${HINT}`);
        expect(roomCreateFailureText({ message: "room size limit: 8" }, true)).toBe(`作れる部屋の大きさは 8 までです。${HINT}`);
        expect(roomCreateFailureText({ message: "room limit: 200" }, true)).toBe(`部屋の数が上限に達しています。今は作れません。${HINT}`);
        expect(roomCreateFailureText({ message: "rate limit exceeded" }, true)).not.toContain("Google");
        expect(roomCreateFailureText({ message: "name must be 1-30 characters" }, true)).toBe("部屋を作れませんでした。");
    });

    test("ほかの理由は、作れなかったことだけを知らせる", () => {
        for (const error of [null, undefined, "room limit per user: 3", { message: 1 }, new Error("no socket"), { code: 7, message: "name must be 1-30 characters" }]) {
            expect(roomCreateFailureText(error, false)).toBe("部屋を作れませんでした。");
        }
    });
});

describe("parseRoomLimits", () => {
    test("サーバーの応答から、自分の上限を読む", () => {
        expect(parseRoomLimits({ maxRooms: 1, maxSize: 8, isGuest: true })).toEqual({ maxRooms: 1, maxSize: 8, isGuest: true });
        expect(parseRoomLimits({ maxRooms: 0, maxSize: 64, isGuest: false })).toEqual({ maxRooms: 0, maxSize: 64, isGuest: false });
    });

    test("形の違う応答は使わない", () => {
        for (const data of [null, undefined, {}, { maxRooms: 1, maxSize: "8", isGuest: true }, { maxRooms: 1, maxSize: 1, isGuest: true }, { maxRooms: 1, maxSize: 8.5, isGuest: true }, { maxRooms: -1, maxSize: 8, isGuest: true }, { maxRooms: 1, maxSize: 8 }]) {
            expect(parseRoomLimits(data)).toBeNull();
        }
    });
});
