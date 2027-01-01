/**
 * E2E テスト: URL パラメータ ?ot でのオセロパネル表示
 *
 * 仕様: docs/20-仕様書.md ⭐️URLスキーム規約
 *   - ?ot=123 オセロパネル表示 + オセロゲーム番号123を処理
 *   - ?ot (値なし) オセロパネル表示のみ
 *   - ?ot= (空値) オセロパネル表示のみ
 *   - ?ot=abc (非数値) オセロパネル表示のみ
 *   - URL パラメータなし パネル自動オープンなし
 *
 * 前提:
 *   - Vite dev サーバが起動済み (webServer で自動起動)
 *   - Nakama サーバが起動済み
 */
import { test, expect, type ConsoleMessage, type Page } from "@playwright/test";
import { openAndLogin } from "./helpers";

/** 存在しないゲーム番号を開いたときの、画面中央の警告 */
const NOT_FOUND_TEXT = /リバーシゲーム番号.*は存在しないか終了済みです/;
/** 警告が出ないことを確かめる前の待ち時間（ゲーム一覧の受信後に出るため） */
const NOT_FOUND_WAIT_MS = 1_000;

/** コンソールログ収集ヘルパー */
function collectLogs(page: Page) {
  const logs: { type: string; text: string }[] = [];
  page.on("console", (msg: ConsoleMessage) => {
    logs.push({ type: msg.type(), text: msg.text() });
  });
  return logs;
}

test.describe("URL パラメータ ?ot", () => {
  test("?ot=1 (存在しないゲーム番号): パネルが開き、not-found 警告が出る", async ({ page }) => {
    const logs = collectLogs(page);
    await openAndLogin(page, "/?ot=1");
    await expect(page.locator("#renderCanvas")).toBeVisible();

    // オセロパネルが表示される
    await expect(page.locator("#othello-panel")).toBeVisible({ timeout: 10_000 });

    // 捕捉ログの確認
    const logTexts = logs.map((l) => l.text);
    expect(logTexts.some((t) => /URL \?ot=1 captured/.test(t)), "?ot=1 captured ログなし").toBe(true);
    expect(logTexts.some((t) => /URL \?ot=1 → オセロパネルを開く/.test(t)), "パネルオープンログなし").toBe(true);

    // gameNo=1 は存在しないので not-found 警告
    await expect(page.getByText(NOT_FOUND_TEXT)).toBeVisible({ timeout: 10_000 });
  });

  test("?ot (値なし): パネルのみ開く", async ({ page }) => {
    const logs = collectLogs(page);
    await openAndLogin(page, "/?ot");
    await expect(page.locator("#renderCanvas")).toBeVisible();

    await expect(page.locator("#othello-panel")).toBeVisible({ timeout: 10_000 });

    const logTexts = logs.map((l) => l.text);
    expect(logTexts.some((t) => /URL \?ot captured \(no gameNo/.test(t)), "?ot (no gameNo) captured ログなし").toBe(true);
    expect(logTexts.some((t) => /URL \?ot → オセロパネルを開く/.test(t)), "パネルオープンログなし").toBe(true);

    // gameNo なしなので not-found 警告は出ない
    await page.waitForTimeout(NOT_FOUND_WAIT_MS);
    await expect(page.getByText(NOT_FOUND_TEXT), "?ot のみで not-found 警告が誤って出た").toHaveCount(0);
  });

  test("?ot= (空値): パネルのみ開く", async ({ page }) => {
    const logs = collectLogs(page);
    await openAndLogin(page, "/?ot=");
    await expect(page.locator("#renderCanvas")).toBeVisible();

    await expect(page.locator("#othello-panel")).toBeVisible({ timeout: 10_000 });

    const logTexts = logs.map((l) => l.text);
    expect(logTexts.some((t) => /URL \?ot captured \(no gameNo/.test(t)), "?ot= captured ログなし").toBe(true);
  });

  test("?ot=abc (非数値): パネルのみ開く", async ({ page }) => {
    const logs = collectLogs(page);
    await openAndLogin(page, "/?ot=abc");
    await expect(page.locator("#renderCanvas")).toBeVisible();

    await expect(page.locator("#othello-panel")).toBeVisible({ timeout: 10_000 });

    const logTexts = logs.map((l) => l.text);
    expect(logTexts.some((t) => /URL \?ot captured \(no gameNo/.test(t)), "?ot=abc captured ログなし").toBe(true);

    await page.waitForTimeout(NOT_FOUND_WAIT_MS);
    await expect(page.getByText(NOT_FOUND_TEXT), "?ot=abc で not-found 警告が誤って出た").toHaveCount(0);
  });

  test("パラメータなし: パネルは自動オープンされない", async ({ page }) => {
    const logs = collectLogs(page);
    await openAndLogin(page);
    await expect(page.locator("#renderCanvas")).toBeVisible();

    // ログイン後しばらく待って、パネルが開かれていないことを確認
    await page.waitForTimeout(1_000);
    await expect(page.locator("#othello-panel")).toBeHidden();

    const logTexts = logs.map((l) => l.text);
    expect(logTexts.some((t) => /URL \?ot/.test(t)), "?ot 関連ログが出ている").toBe(false);
  });
});
