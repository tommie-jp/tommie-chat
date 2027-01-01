/**
 * E2E テスト: 地面の編集を始めるスマホのボタン
 *
 * スマホではメニューを出さないので、☰ の隣のボタンで始める。
 * 自分の部屋でだけ見え、最初の部屋と PC では見えないことを確かめる。
 */
import { devices, type Page } from "@playwright/test";
import { expect, openAndLogin, test, waitForLogin } from "./helpers";

/** 部屋を作って、そこへ移る */
async function enterOwnRoom(page: Page): Promise<void> {
  const roomName = `e2e_ground_${Date.now()}`;
  const answers = [roomName, "2"]; // 部屋名、サイズの順に聞かれる
  page.on("dialog", (dialog) => dialog.accept(answers.shift()));
  await page.evaluate(() => document.getElementById("menu-rooms")?.click());
  await page.locator("#room-create-btn").click();
  const row = page.locator("#room-list-tbody > tr", { hasText: roomName });
  await waitForLogin(page, () => row.click());
}

test.describe("スマホ", () => {
  // defaultBrowserType は test.use で変えられないので、画面の大きさとタッチの設定だけを使う
  const { defaultBrowserType: _browser, ...iphone } = devices["iPhone 13"];
  test.use({ ...iphone, locale: "ja-JP" });

  test("自分の部屋でだけボタンが見え、押すたびに編集を始めたりやめたりする", async ({ page }, testInfo) => {
    await openAndLogin(page);
    const button = page.locator("#ground-edit-btn");
    const bar = page.locator("#ground-edit-bar");
    await expect(page.locator("#menu-btn")).toBeVisible();
    await expect(button).toBeHidden(); // 最初の部屋は、誰も編集できない

    await enterOwnRoom(page);
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.tap();
    await expect(bar).toBeVisible();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: `test/ss/ground-edit-button-${testInfo.project.name}.png` });

    await button.tap();
    await expect(bar).toBeHidden();
    await expect(button).toHaveAttribute("aria-pressed", "false");
  });
});

test("PC では、自分の部屋でもボタンを出さず、メニューの項目を出す", async ({ page }) => {
  await openAndLogin(page);
  await enterOwnRoom(page);
  await page.locator("#menu-btn").click();
  await expect(page.locator("#menu-ground-edit")).toBeVisible();
  await expect(page.locator("#ground-edit-btn")).toBeHidden();
});
