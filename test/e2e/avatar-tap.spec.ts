/**
 * E2E テスト: 自分のアバターを押すと、アバター選択のパネルが開く。アバターにマウスを載せると、名前が出る
 *
 * スマホでは、開いたパネルがアバターの上に重なることがある。同じタップがパネルの中まで押さないことも確かめる。
 */
import { devices, type Page } from "@playwright/test";
import { expect, openAndLogin, test } from "./helpers";

interface Point { x: number; y: number }
interface Vector { x: number; y: number; z: number }
interface GameWindow {
  game: {
    nakama: { selfSessionId: string | null };
    playerTextureUrl: string;
    targetPosition: Vector | null;
    spriteAvatarSystem: { bodyOf(id: string): { center: Vector; width: number; height: number } | null };
    scene: { getTransformNodeByName(name: string): { getChildMeshes(): { isEnabled(): boolean }[] } | null };
    camera: { getTransformationMatrix(): { m: ArrayLike<number> } };
  };
}

/** ログイン後に順に出る「表示名を設定」と掲示板を閉じる。座標で押す操作では、自動で閉じる仕組みが働かないため */
async function closeDialogs(page: Page): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet++) {
    if (await page.locator(".dn-modal").count() > 0) quiet = -1;
    await expect(page.locator("#menu-btn")).toBeVisible(); // ここで openAndLogin の仕組みが閉じる
    await page.waitForTimeout(300);
  }
}

/** アバターの中心が、画面のどこに見えているか */
async function avatarOnScreen(page: Page, avatarId = "__self__"): Promise<Point> {
  await page.waitForFunction((id) => (window as unknown as GameWindow).game.spriteAvatarSystem.bodyOf(id) !== null, avatarId);
  await closeDialogs(page);
  await page.waitForTimeout(500); // 画面の大きさとカメラが落ち着くまで
  return page.evaluate((id) => {
    const { game } = window as unknown as GameWindow;
    const { x, y, z } = game.spriteAvatarSystem.bodyOf(id)!.center;
    const m = game.camera.getTransformationMatrix().m;
    const along = (i: number): number => x * m[i] + y * m[4 + i] + z * m[8 + i] + m[12 + i];
    const rect = document.getElementById("renderCanvas")!.getBoundingClientRect();
    return {
      x: rect.left + (along(0) / along(3) + 1) / 2 * rect.width,
      y: rect.top + (1 - along(1) / along(3)) / 2 * rect.height,
    };
  }, avatarId);
}

const isWalking = (page: Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as GameWindow).game.targetPosition !== null);
const avatarUrl = (page: Page): Promise<string> =>
  page.evaluate(() => (window as unknown as GameWindow).game.playerTextureUrl);

test("PC: 自分のアバターのクリックで開く。もう一度押しても閉じず、ドラッグと、隣の地面のクリックでは開かない", async ({ page }) => {
  await openAndLogin(page);
  const panel = page.locator("#avatar-panel");
  const self = await avatarOnScreen(page);

  // カメラを回すドラッグ
  await page.mouse.move(self.x, self.y);
  await page.mouse.down();
  await page.mouse.move(self.x + 80, self.y, { steps: 5 });
  await page.mouse.up();
  await expect(panel).toBeHidden();

  await page.mouse.click(self.x, self.y);
  await expect(panel).toBeVisible();
  expect(await isWalking(page)).toBe(false);
  await page.screenshot({ path: "test/ss/avatar-tap-pc.png" });

  await page.waitForTimeout(600); // ダブルクリックにしない
  await page.mouse.click(self.x, self.y);
  await expect(panel).toBeVisible();

  await page.locator("#avatar-close").click();
  await expect(panel).toBeHidden();
  await page.mouse.click(self.x + 150, self.y + 60);
  expect(await isWalking(page)).toBe(true);
  await expect(panel).toBeHidden();
});

test("PC: ほかの人と自分のアバターにマウスを載せている間だけ、名前の札が出る", async ({ page, browser }) => {
  await openAndLogin(page);
  const otherContext = await browser.newContext();
  try {
    const otherPage = await otherContext.newPage();
    await openAndLogin(otherPage);
    const otherId = await otherPage.evaluate(() => (window as unknown as GameWindow).game.nakama.selfSessionId);
    if (!otherId) throw new Error("相手のセッション ID がありません");
    // 2 人は同じ所に現れることがあるので、相手を離す
    await otherPage.keyboard.down("d");
    await otherPage.waitForTimeout(700);
    await otherPage.keyboard.up("d");
    await page.waitForTimeout(1000);

    const isLabelShown = (): Promise<boolean> => page.evaluate(() =>
      (window as unknown as GameWindow).game.scene.getTransformNodeByName("avatarHoverAnchor")!.getChildMeshes().some((mesh) => mesh.isEnabled()));
    const other = await avatarOnScreen(page, otherId);
    await page.mouse.move(other.x, other.y);
    await expect.poll(isLabelShown).toBe(true);
    await page.screenshot({ path: "test/ss/avatar-hover-pc.png" });

    await page.mouse.move(other.x, other.y + 200); // 何もない地面
    await expect.poll(isLabelShown).toBe(false);

    const self = await avatarOnScreen(page);
    await page.mouse.move(self.x, self.y);
    await expect.poll(isLabelShown).toBe(true);
    await page.screenshot({ path: "test/ss/avatar-hover-self-pc.png" });
  } finally {
    await otherContext.close();
  }
});

test.describe("スマホ", () => {
  // defaultBrowserType は test.use で変えられないので、画面の大きさとタッチの設定だけを使う
  const { defaultBrowserType: _browser, ...iphone } = devices["iPhone 13"];
  test.use({ ...iphone, locale: "ja-JP" });

  test("自分のアバターのタップで開き、同じタップでアバターは変わらない", async ({ page }) => {
    await openAndLogin(page);
    const panel = page.locator("#avatar-panel");
    const self = await avatarOnScreen(page);
    const before = await avatarUrl(page);

    await page.touchscreen.tap(self.x, self.y);
    await expect(panel).toBeVisible();
    await page.waitForTimeout(500);
    await expect(panel).toBeVisible();
    expect(await avatarUrl(page)).toBe(before);
    expect(await isWalking(page)).toBe(false);
    await page.screenshot({ path: "test/ss/avatar-tap-mobile.png" });
  });
});
