/**
 * E2E テスト: 部屋の削除ボタン (X)
 *
 * 部屋一覧の表はスマホの画面より広い。X の列は、横にスクロールしなくても見えて押せることを確かめる。
 */
import { devices } from "@playwright/test";
import { expect, openAndLogin, test } from "./helpers";

const ROOM_NAME = `e2e_room_del_${Date.now()}`;

// defaultBrowserType は test.use で変えられないので、画面の大きさとタッチの設定だけを使う
const { defaultBrowserType: _browser, ...iphone } = devices["iPhone 13"];
test.use({ ...iphone, locale: "ja-JP" });

test("スマホでも、自分の部屋の X が横スクロールなしで見えて、押すと消せる", async ({ page }) => {
  await openAndLogin(page);
  const answers = [ROOM_NAME, "2"]; // 部屋名、サイズの順に聞かれる
  page.on("dialog", (dialog) => dialog.accept(answers.shift()));
  await page.evaluate(() => document.getElementById("menu-rooms")?.click());
  await page.locator("#room-create-btn").click();

  const row = page.locator("#room-list-tbody > tr", { hasText: ROOM_NAME });
  const deleteButton = row.getByRole("button", { name: "✕" });
  await expect(deleteButton).toBeVisible();
  await row.evaluate((e) => e.scrollIntoView({ block: "center", inline: "nearest" }));
  await page.locator("#room-list-scroll").evaluate((e) => { e.scrollLeft = 0; });
  await page.screenshot({ path: "test/ss/room-delete-button.png" });
  await expect(deleteButton).toBeInViewport({ ratio: 1 });

  await deleteButton.tap();
  await expect(row).toHaveCount(0);
});
