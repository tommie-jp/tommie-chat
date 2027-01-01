import { createHash, webcrypto } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";

/** public/js/google-oauth.js が window に生やす API のうち、ここで使う分 */
interface OAuthApi {
    startLink: () => { popup: unknown; promise: Promise<string> };
    takeCodeVerifier: () => string | null;
    whenPkceReady: () => Promise<void>;
}

const CLIENT_ID = "1234567890-ours.apps.googleusercontent.com";
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

/** 画面の代わりを用意して、スクリプトを読み込む。opened には、window.open に渡した URL が入る */
async function load(subtle: "real" | "slow" | "none" = "real") {
    const storage = new Map<string, string>();
    const opened: string[] = [];
    const getRandomValues = (a: Uint8Array<ArrayBuffer>) => webcrypto.getRandomValues(a);
    const crypto = {
        real: webcrypto,
        slow: { getRandomValues, subtle: { digest: () => new Promise<ArrayBuffer>(() => {}) } }, // ハッシュの計算が終わらない
        none: { getRandomValues }, // http の LAN など、安全でない場所では subtle がない
    }[subtle];
    const win: Record<string, unknown> = {
        crypto,
        open: (url: string) => { opened.push(url); return { closed: false }; },
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    vi.stubGlobal("window", win);
    vi.stubGlobal("crypto", crypto);
    vi.stubGlobal("location", { origin: "https://example.test", href: "" });
    vi.stubGlobal("document", { querySelector: () => ({ getAttribute: () => CLIENT_ID }) });
    vi.stubGlobal("sessionStorage", {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => { storage.set(k, v); },
        removeItem: (k: string) => { storage.delete(k); },
    });
    vi.resetModules();
    // @ts-expect-error 型のない、画面用のスクリプト
    await import("../public/js/google-oauth.js");
    return { api: win.tommieGoogleOAuth as OAuthApi, storage, opened };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("google-oauth.js の PKCE", () => {
    test("Google への要求に、合言葉のハッシュ (S256) を付け、合言葉そのものは URL に出さない", async () => {
        const { api, storage, opened } = await load();
        await api.whenPkceReady();
        vi.useFakeTimers(); // コードを待つ見回りを、走らせない
        api.startLink();

        const url = new URL(opened[0]);
        const verifier = storage.get("oauth_code_verifier")!;
        expect(verifier).toMatch(VERIFIER);
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
        expect(opened[0]).not.toContain(verifier);
        // 今までの項目も残っている
        expect([url.origin + url.pathname, url.searchParams.get("client_id"), url.searchParams.get("response_type"), url.searchParams.get("redirect_uri")])
            .toEqual(["https://accounts.google.com/o/oauth2/v2/auth", CLIENT_ID, "code", "https://example.test/oauth-callback.html"]);
        expect(url.searchParams.get("state")).toBe(storage.get("oauth_state"));
    });

    test("合言葉は 1 回だけ取り出せる。サーバーへ送ったら、残さない", async () => {
        const { api, storage } = await load();
        await api.whenPkceReady();
        vi.useFakeTimers();
        api.startLink();
        const verifier = storage.get("oauth_code_verifier");
        expect(api.takeCodeVerifier()).toBe(verifier);
        expect(api.takeCodeVerifier()).toBeNull();
        expect(storage.has("oauth_code_verifier")).toBe(false);
    });

    test("連携を始めるたびに、別の合言葉を使う", async () => {
        const { api, storage } = await load();
        const seen = new Set<string>();
        for (let i = 0; i < 3; i++) {
            await api.whenPkceReady();
            vi.useFakeTimers();
            api.startLink();
            seen.add(storage.get("oauth_code_verifier")!);
            vi.useRealTimers();
        }
        expect(seen.size).toBe(3);
    });

    test("ハッシュの用意が間に合わないときと、ハッシュを使えない場所では、plain の方式で続ける (ポップアップは、すぐ開く)", async () => {
        for (const subtle of ["slow", "none"] as const) {
            const { api, storage, opened } = await load(subtle);
            if (subtle === "none") await api.whenPkceReady();
            vi.useFakeTimers();
            api.startLink(); // slow のときは、用意が終わらないまま呼ぶ
            const url = new URL(opened[0]);
            const verifier = storage.get("oauth_code_verifier")!;
            expect(verifier).toMatch(VERIFIER);
            expect([url.searchParams.get("code_challenge_method"), url.searchParams.get("code_challenge")]).toEqual(["plain", verifier]);
            vi.useRealTimers();
            vi.unstubAllGlobals();
        }
    });
});
