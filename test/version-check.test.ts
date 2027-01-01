import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

import { VersionCheck, parseVersion } from "../src/VersionCheck";

describe("parseVersion", () => {
    test("今の app-init.js から、版とコミット番号を取り出せる", () => {
        expect(parseVersion(readFileSync("public/js/app-init.js", "utf8"))).toMatch(/^\d+\.\d+\.\d+#\d+$/);
    });

    test("メンテナンス画面など、版のない物は null にする", () => {
        expect(parseVersion("<!DOCTYPE html><title>メンテナンス中</title>")).toBeNull();
    });
});

describe("VersionCheck", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    const setup = ({ latest = "0.2.0#2", isTouched = false, reloadedFor = null as string | null } = {}) => {
        const saved = new Map(reloadedFor ? [["reloadedForVersion", reloadedFor]] : []);
        const deps = {
            current: "0.1.0#1",
            fetchLatest: vi.fn(async (): Promise<string | null> => latest),
            isTouched: () => isTouched,
            reload: vi.fn(),
            ask: vi.fn(),
            storage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } },
        };
        return { check: new VersionCheck(deps), deps };
    };

    test("同じ版なら、何もしない", async () => {
        const { check, deps } = setup({ latest: "0.1.0#1" });
        await check.onOpen();
        await check.onReturn();
        expect(deps.reload).not.toHaveBeenCalled();
        expect(deps.ask).not.toHaveBeenCalled();
    });

    test("開いた直後に違う版だと分かれば、自動で読み込み直す", async () => {
        const { check, deps } = setup();
        await check.onOpen();
        expect(deps.reload).toHaveBeenCalledTimes(1);
        expect(deps.ask).not.toHaveBeenCalled();
    });

    test("もう操作を始めていたら、自動では読み込み直さず、尋ねる", async () => {
        const { check, deps } = setup({ isTouched: true });
        await check.onOpen();
        expect(deps.reload).not.toHaveBeenCalled();
        expect(deps.ask).toHaveBeenCalledTimes(1);
    });

    test("読み込み直しても古いままなら、繰り返さずに尋ねる", async () => {
        const { check, deps } = setup({ reloadedFor: "0.2.0#2" });
        await check.onOpen();
        expect(deps.reload).not.toHaveBeenCalled();
        expect(deps.ask).toHaveBeenCalledTimes(1);
    });

    test("遊んでいる途中は自動で読み込み直さず、同じ版について 1 回だけ尋ねる。次の版が出たら、また尋ねる", async () => {
        const { check, deps } = setup();
        await check.onReturn();
        await check.onReturn();
        expect(deps.reload).not.toHaveBeenCalled();
        expect(deps.ask).toHaveBeenCalledTimes(1);
        deps.fetchLatest.mockResolvedValue("0.3.0#3");
        await check.onReturn();
        expect(deps.ask).toHaveBeenCalledTimes(2);
    });

    test("版を取れなければ、警告を出して今の画面を使い続ける", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { check, deps } = setup();
        deps.fetchLatest.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(null);
        await check.onOpen();
        await check.onReturn();
        expect(warn).toHaveBeenCalledTimes(2);
        expect(deps.reload).not.toHaveBeenCalled();
        expect(deps.ask).not.toHaveBeenCalled();
    });
});
