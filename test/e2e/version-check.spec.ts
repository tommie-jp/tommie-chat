import type { Page } from "@playwright/test";
import { expect, openAndLogin, test, waitForLogin } from "./helpers";

const APP_INIT = "**/js/app-init.js*";

/** app-init.js の版を書き換える。ページが読み込む分 (script) と、版の確認で取る分 (fetch) を、別の版にできる */
async function serveVersions(page: Page, versions: { page: () => string; server: () => string }): Promise<void> {
  await page.route(APP_INIT, async (route) => {
    const response = await route.fetch();
    const version = route.request().resourceType() === "script" ? versions.page() : versions.server();
    const body = (await response.text()).replace(/APP_VERSION = "[^"]*"/, `APP_VERSION = "${version}"`);
    await route.fulfill({ response, body });
  });
}

const versionOf = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as { APP_VERSION: string }).APP_VERSION);

// 本番とテスト版では Service Worker が通信を引き受け、page.route の差し替えが効かないので止める
test.use({ locale: "ja-JP", serviceWorkers: "block" });

test.describe("画面の版の確認", () => {
  test("古い画面を開いたら、自動で新しい画面に読み込み直す", async ({ page }) => {
    let opened = 0;
    await serveVersions(page, { page: () => (opened++ === 0 ? "0.0.1" : "0.0.2"), server: () => "0.0.2" }); // 2 回目からは、新しい画面が届く
    // page.evaluate はユーザーの操作とみなされ、自動の読み込み直しを止めるので、起動のログで見分ける
    const renewed = page.waitForEvent("console", { predicate: (msg) => msg.text().includes("tommieChat v0.0.2"), timeout: 20_000 });
    await page.goto("/");
    await renewed;
    await page.waitForTimeout(2000);
    await expect(page.locator(".toast-bubble", { hasText: "新しい版" })).toHaveCount(0);
  });

  test("遊んでいる途中に更新されたら、つながり直したときに知らせ、ボタンで読み込み直す", async ({ page }) => {
    let version = "0.0.1";
    await serveVersions(page, { page: () => version, server: () => version });
    await openAndLogin(page);
    await page.locator("#chatInput").fill("書きかけ");

    version = "0.0.2";
    await page.evaluate(() => (window as unknown as { game: { nakama: { socket: { disconnect(fire: boolean): void } } } }).game.nakama.socket.disconnect(true));
    const notice = page.locator(".toast-bubble", { hasText: "新しい版" });
    await expect(notice).toBeVisible({ timeout: 20_000 });
    expect(await page.locator("#chatInput").inputValue()).toBe("書きかけ"); // 勝手には読み込み直さない
    await page.waitForTimeout(500);
    await page.screenshot({ path: "test/ss/version-notice.png" });

    await waitForLogin(page, () => notice.getByRole("button", { name: "更新する" }).click());
    expect(await versionOf(page)).toBe("0.0.2");
  });
});
