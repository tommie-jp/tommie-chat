/**
 * E2E テスト: 地面の編集を始める、☰ の隣のボタン
 *
 * 自分の部屋でだけ見え、最初の部屋では見えないことを、スマホと PC で確かめる。
 * PC ではメニューの項目からも始められる。
 */
import { devices } from "@playwright/test";
import { enterOwnRoom, expect, openAndLogin, test } from "./helpers";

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
    // 文章で AI に頼む入力欄は、管理者と Google 連携済みの人にだけ出す (テストの利用者は端末認証だけ)
    await expect(page.locator("#ground-plan-row")).toBeHidden();
    await expect(page.locator("#ground-plan-status")).toBeHidden();
    await page.screenshot({ path: `test/ss/ground-edit-button-${testInfo.project.name}.png` });

    await button.tap();
    await expect(bar).toBeHidden();
    await expect(button).toHaveAttribute("aria-pressed", "false");
  });
});

test("PC でも、自分の部屋でだけボタンが見え、メニューの項目と同じように使える", async ({ page }, testInfo) => {
  await openAndLogin(page);
  const button = page.locator("#ground-edit-btn");
  const bar = page.locator("#ground-edit-bar");
  const menuButton = page.locator("#menu-btn");
  await expect(menuButton).toBeVisible();
  await expect(button).toBeHidden(); // 最初の部屋は、誰も編集できない

  await enterOwnRoom(page);
  await expect(button).toBeInViewport({ ratio: 1 });
  const [menuBox, box] = [await menuButton.boundingBox(), await button.boundingBox()];
  expect([box?.width, box?.height, box?.y]).toEqual([menuBox?.width, menuBox?.height, menuBox?.y]); // ☰ と同じ大きさで並ぶ

  await button.click();
  await expect(bar).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: `test/ss/ground-edit-button-pc-${testInfo.project.name}.png` });
  await button.click();
  await expect(bar).toBeHidden();

  // メニューの項目から始めても、ボタンの印が合う
  await menuButton.click();
  await page.locator("#menu-ground-edit").click();
  await expect(bar).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
});
