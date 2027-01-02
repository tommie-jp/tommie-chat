/**
 * E2E テスト: 画面の左下の部屋名
 *
 * PC では長い部屋名が省かれずに見え、iPhone では画面の角の丸みやホームバーに隠れないことを確かめる。
 * サーバーの URL は、開発者モードのときだけ、部屋名の前に出る。
 */
import { devices, type Page } from "@playwright/test";
import { expect, openAndLogin, test, waitForLogin } from "./helpers";

const ROOM_NAME = `e2e_footer_${Date.now()}_長い名前`.padEnd(30, "あ"); // 部屋名の上限の 30 文字

async function enterLongNameRoom(page: Page): Promise<void> {
  const answers = [ROOM_NAME, "2"]; // 部屋名、サイズの順に聞かれる
  page.on("dialog", (dialog) => dialog.accept(answers.shift()));
  await page.evaluate(() => document.getElementById("menu-rooms")?.click());
  await page.locator("#room-create-btn").click();
  const row = page.locator("#room-list-tbody > tr", { hasText: ROOM_NAME });
  await waitForLogin(page, () => row.click());
  await expect(page.locator("#cd-world")).toHaveText(ROOM_NAME);
  await page.evaluate(() => document.getElementById("menu-rooms")?.click()); // 一覧を閉じる
}

const isCut = (page: Page, selector: string) =>
  page.locator(selector).evaluate((e) => e.scrollWidth > e.clientWidth);

/** 左下の表示の右端から、右下のバージョン表示の左端までの幅。負なら重なっている */
async function gapToVersion(page: Page): Promise<number> {
  const position = await page.locator("#cd-pos").boundingBox();
  const version = await page.locator("#app-footer-version").boundingBox();
  if (!position || !version) throw new Error("左下の座標か、バージョン表示が見えない");
  return version.x - (position.x + position.width);
}

test.describe("PC", () => {
  test.use({ viewport: { width: 1000, height: 700 } });

  test("長い部屋名が省かれずに見え、開発者モードでだけ URL が前に出る", async ({ page }) => {
    await openAndLogin(page);
    await enterLongNameRoom(page);
    await expect(page.locator("#cd-server")).toBeHidden();
    await expect.poll(() => isCut(page, "#cd-world")).toBe(false);
    expect(await gapToVersion(page)).toBeGreaterThan(0);
    await page.screenshot({ path: "test/ss/room-name-footer-pc.png" });

    await page.evaluate(() => document.getElementById("devModeBtn")?.click());
    const server = page.locator("#cd-server");
    await expect(server).toBeVisible();
    await expect(server).toHaveText(new URL(page.url()).origin);
    expect(await isCut(page, "#cd-server")).toBe(false);
    const [serverBox, nameBox] = [await server.boundingBox(), await page.locator("#cd-world").boundingBox()];
    expect(serverBox!.x + serverBox!.width).toBeLessThanOrEqual(nameBox!.x);
    expect(await gapToVersion(page)).toBeGreaterThan(0);
    await page.screenshot({ path: "test/ss/room-name-footer-pc-dev.png" });
  });
});

// 画面の全体を使うとき (ホーム画面から開いたとき) の iPhone。角の丸みの半径は、いちばん大きい機種に合わせる
const CORNER_RADIUS = 62;
const { defaultBrowserType: _browser, ...iphone } = devices["iPhone 13"];
const IPHONES = {
  portrait: { viewport: { width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  landscape: { viewport: { width: 844, height: 390 }, insets: { top: 0, bottom: 21, left: 47, right: 47 } },
};

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} が見えない`);
  return box;
}

/** 四角の左下の角が、画面の左下の丸みの内側 (見える側) にあるか */
function isInsideCorner(box: Box, screenHeight: number): boolean {
  const dx = CORNER_RADIUS - box.x;
  const dy = CORNER_RADIUS - (screenHeight - box.y - box.height);
  return dx <= 0 || dy <= 0 || Math.hypot(dx, dy) <= CORNER_RADIUS;
}

for (const [name, { viewport, insets }] of Object.entries(IPHONES)) {
  test.describe(`iPhone (${name})`, () => {
    test.use({ ...iphone, viewport, locale: "ja-JP" });

    test("部屋名も URL も、画面の角の丸み・ホームバー・ほかの表示に隠れない", async ({ page }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
      await openAndLogin(page);
      await enterLongNameRoom(page);

      const expectVisible = async (selectors: string[]) => {
        await expect.poll(() => gapToVersion(page)).toBeGreaterThan(0);
        const input = await boxOf(page, "#chatInput");
        for (const selector of selectors) {
          const box = await boxOf(page, selector);
          expect(isInsideCorner(box, viewport.height), `${selector} が角の丸みにかかる`).toBe(true);
          expect(box.y + box.height, `${selector} がホームバーにかかる`).toBeLessThanOrEqual(viewport.height - insets.bottom);
          const isApart = box.x + box.width <= input.x || box.y >= input.y + input.height;
          expect(isApart, `${selector} が入力欄に重なる`).toBe(true);
        }
      };

      await expectVisible(["#cd-world", "#cd-pos"]);
      await page.screenshot({ path: `test/ss/room-name-footer-${name}.png` });

      await page.evaluate(() => document.getElementById("devModeBtn")?.click());
      await expect(page.locator("#cd-server")).toBeVisible();
      await expectVisible(["#cd-server", "#cd-world", "#cd-pos"]);
      expect(await isCut(page, "#cd-server")).toBe(false);
      await page.screenshot({ path: `test/ss/room-name-footer-${name}-dev.png` });
    });
  });
}
