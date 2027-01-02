/**
 * E2E テスト: 自分のアバターを押すとアバター選択が、ほかの人のアバターを押すとプレイヤーリストが開く。
 * アバターにマウスを載せると名前が出て、開発者モードでは情報も出る
 *
 * スマホでは、開いたパネルがアバターの上に重なることがある。同じタップがパネルの中まで押さないことも確かめる。
 */
import { devices, type Browser, type Page } from "@playwright/test";
import { expect, openAndLogin, test } from "./helpers";

interface Point { x: number; y: number }
interface Vector { x: number; y: number; z: number }
interface LabelMesh { isEnabled(): boolean; getBoundingInfo(): { boundingBox: { vectorsWorld: Vector[] } } }
interface GameWindow {
  game: {
    nakama: {
      selfSessionId: string | null;
      sendInitPos(x: number, z: number, ry: number, url: string, col: number, row: number): Promise<void>;
    };
    playerBox: { position: { x: number; z: number } };
    playerTextureUrl: string;
    targetPosition: Vector | null;
    spriteAvatarSystem: { bodyOf(id: string): { center: Vector; width: number; height: number } | null };
    scene: { getTransformNodeByName(name: string): { getChildMeshes(): LabelMesh[] } | null };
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

/** 指を置く。返した関数で離す。Playwright の touchscreen は、すぐ離すタップしかできない */
async function touchDown(page: Page, at: Point): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  };
}

/** アバターの名前の札が出ているか */
const isNameShown = (page: Page): Promise<boolean> => page.evaluate(() =>
  (window as unknown as GameWindow).game.scene.getTransformNodeByName("avatarHoverAnchor")!.getChildMeshes().some((mesh) => mesh.isEnabled()));
/** アバターの名前の札の、画面での上下の端 */
const nameLabelOnScreen = (page: Page): Promise<{ top: number; bottom: number }> => page.evaluate(() => {
  const { game } = window as unknown as GameWindow;
  const plane = game.scene.getTransformNodeByName("avatarHoverAnchor")!.getChildMeshes().find((mesh) => mesh.isEnabled())!;
  const rect = document.getElementById("renderCanvas")!.getBoundingClientRect();
  const m = game.camera.getTransformationMatrix().m;
  const yOf = ({ x, y, z }: Vector): number => {
    const along = (i: number): number => x * m[i] + y * m[4 + i] + z * m[8 + i] + m[12 + i];
    return rect.top + (1 - along(1) / along(3)) / 2 * rect.height;
  };
  const ys = plane.getBoundingInfo().boundingBox.vectorsWorld.map(yOf);
  return { top: Math.min(...ys), bottom: Math.max(...ys) };
});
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

/** 別の人をログインさせ、自分の隣に立たせて、そのセッション ID を渡す */
async function withOtherPlayer(page: Page, browser: Browser, run: (otherId: string) => Promise<void>): Promise<void> {
  const otherContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
  try {
    const otherPage = await otherContext.newPage();
    await openAndLogin(otherPage);
    const otherId = await otherPage.evaluate(() => (window as unknown as GameWindow).game.nakama.selfSessionId);
    if (!otherId) throw new Error("相手のセッション ID がありません");
    // 初めに立つ場所は人ごとに違い、相手がパネルの裏や画面の外になることがある。画面で自分のすぐ左に立たせる
    const beside = await page.evaluate(() => {
      const { x, z } = (window as unknown as GameWindow).game.playerBox.position;
      return { x: x + 1.5, z };
    });
    await otherPage.evaluate(async ({ x, z }) => {
      const { game } = window as unknown as GameWindow;
      Object.assign(game.playerBox.position, { x, z });
      await game.nakama.sendInitPos(x, z, 0, game.playerTextureUrl, 0, 0);
    }, beside);
    await page.waitForTimeout(1000);
    await run(otherId);
  } finally {
    await otherContext.close();
  }
}

/** リストで選ばれているのがその人だけで、行がリストの見える範囲にあること */
async function expectSelectedInList(page: Page, sessionId: string): Promise<void> {
  const selected = page.locator("#user-list-body tr.selected");
  await expect(page.locator("#user-list-panel")).toBeVisible();
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-sid", sessionId);
  await expect(selected).toBeInViewport();
  await selected.locator("td").first().click({ trial: true }); // ほかのパネルの裏に隠れていれば失敗する
}

test("PC: ほかの人と自分のアバターにマウスを載せて止めている間だけ、名前の札が出る", async ({ page, browser }) => {
  await openAndLogin(page);
  await withOtherPlayer(page, browser, async (otherId) => {
    const isLabelShown = (): Promise<boolean> => isNameShown(page);
    const other = await avatarOnScreen(page, otherId);
    for (let i = 0; i < 12; i++) { // 上で動かしている間は出ない
      await page.mouse.move(other.x + (i % 2 ? 6 : -6), other.y);
      await page.waitForTimeout(100);
      expect(await isLabelShown()).toBe(false);
    }
    await page.mouse.move(other.x, other.y);
    await expect.poll(isLabelShown).toBe(true);
    for (const button of ["left", "right"] as const) { // 押している間は消え、離すと戻る
      await page.mouse.down({ button });
      await expect.poll(isLabelShown).toBe(false);
      await page.waitForTimeout(700);
      expect(await isLabelShown()).toBe(false);
      await page.mouse.up({ button });
      if (button === "left") await page.locator("#user-list-close").click();
      await page.mouse.move(other.x, other.y);
      await expect.poll(isLabelShown).toBe(true);
    }
    await page.screenshot({ path: "test/ss/avatar-hover-pc.png" });

    await page.mouse.move(other.x, other.y + 200); // 何もない地面
    await expect.poll(isLabelShown).toBe(false);

    const self = await avatarOnScreen(page);
    await page.mouse.move(self.x, self.y);
    await expect.poll(isLabelShown).toBe(true);
    await page.screenshot({ path: "test/ss/avatar-hover-self-pc.png" });
  });
});

test("PC: ほかの人のクリックでプレイヤーリストが開き、その人が選ばれる。開発者モードでは、載せると情報が出る", async ({ page, browser }) => {
  await openAndLogin(page);
  await withOtherPlayer(page, browser, async (otherId) => {
    const other = await avatarOnScreen(page, otherId);
    const info = page.locator("#dev-hover-info");
    await page.mouse.move(other.x, other.y);
    await page.waitForTimeout(500);
    await expect(info).toBeHidden();

    await page.evaluate(() => document.body.classList.add("dev-mode"));
    await expect(info).toContainText(`SessionID: ${otherId}`);
    await expect(info).toContainText(/(ログイン時刻|Login Time) ?\([^{}]+\): (今日|\d)/);
    await page.screenshot({ path: "test/ss/dev-hover-player.png" });
    await page.evaluate(() => document.body.classList.remove("dev-mode"));
    await expect(info).toBeHidden();

    await page.mouse.click(other.x, other.y);
    await expectSelectedInList(page, otherId);
    expect(await isWalking(page)).toBe(false);
    await expect(page.locator("#ul-th-time")).toHaveText(/^(ログイン時刻|Login Time) ?\([^{}]+\)/);
    await page.screenshot({ path: "test/ss/player-list-tap-pc.png" });
  });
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

  test("ほかの人のタップでプレイヤーリストが開き、その人が選ばれたままになる", async ({ page, browser }) => {
    await openAndLogin(page);
    await withOtherPlayer(page, browser, async (otherId) => {
      const other = await avatarOnScreen(page, otherId);
      await page.touchscreen.tap(other.x, other.y);
      await expectSelectedInList(page, otherId);
      await page.waitForTimeout(500);
      await expectSelectedInList(page, otherId);
      await page.screenshot({ path: "test/ss/player-list-tap-mobile.png" });
    });
  });

  test("ほかの人の長押しで名前の札が出る。離してもリストは開かず、札は少し残ってから消える。開発者モードでは、情報が次に触れるまで残る", async ({ page, browser }) => {
    await openAndLogin(page);
    await withOtherPlayer(page, browser, async (otherId) => {
      const other = await avatarOnScreen(page, otherId);
      // スマホでは、リストは下のパネルに初めから入っているので、開いたかは、選ばれた行で見る
      const selected = page.locator("#user-list-body tr.selected");
      const lift = await touchDown(page, other);
      await expect.poll(() => isNameShown(page)).toBe(true);
      await page.screenshot({ path: "test/ss/avatar-hold-mobile.png" });
      await lift();
      await page.waitForTimeout(500);
      expect(await isNameShown(page)).toBe(true);
      await expect(selected).toHaveCount(0);
      expect(await isWalking(page)).toBe(false);
      await expect.poll(() => isNameShown(page), { timeout: 5000 }).toBe(false);

      await page.evaluate(() => document.body.classList.add("dev-mode"));
      const info = page.locator("#dev-hover-info");
      const liftAgain = await touchDown(page, other);
      await expect(info).toContainText(`SessionID: ${otherId}`);
      const box = (await info.boundingBox())!;
      const label = await nameLabelOnScreen(page);
      // 名前の札の上。行が多くて入り切らなければ、指の下。どちらでも、札と指には重ねない
      const isAboveLabel = box.y + box.height <= label.top;
      const isBelowFinger = box.y > other.y;
      expect(isAboveLabel || isBelowFinger).toBe(true);
      await page.screenshot({ path: "test/ss/dev-hold-mobile.png" });
      await liftAgain();
      await expect(selected).toHaveCount(0);
      // 名前の札が消えた後も、情報は、次に触れるまで残す
      await expect.poll(() => isNameShown(page), { timeout: 5000 }).toBe(false);
      await page.waitForTimeout(1000);
      await expect(info).toContainText(`SessionID: ${otherId}`);
      expect(await info.boundingBox()).toEqual(box);

      await page.touchscreen.tap(other.x, other.y); // 長押しの後も、タップは前と同じに働く
      await expectSelectedInList(page, otherId);
      await expect(info).toBeHidden();

      // 指を離してすぐ、3D の画面の外 (下の入力欄) に触れても、札が消える頃には消える
      const liftOnce = await touchDown(page, other);
      await expect(info).toBeVisible();
      await liftOnce();
      await page.locator("#chatInput").tap();
      await expect(info).toBeHidden({ timeout: 5000 });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

      // 残している間に開発者モードを切ると消え、入れ直しても戻らない
      const liftThird = await touchDown(page, other);
      await expect(info).toBeVisible();
      await liftThird();
      await expect.poll(() => isNameShown(page), { timeout: 5000 }).toBe(false);
      await expect(info).toBeVisible();
      await page.evaluate(() => document.body.classList.remove("dev-mode"));
      await expect(info).toBeHidden();
      await page.evaluate(() => document.body.classList.add("dev-mode"));
      await page.waitForTimeout(500);
      await expect(info).toBeHidden();
    });
  });

  test("何もない地面は、長く押してから離しても歩く", async ({ page }) => {
    await openAndLogin(page);
    const self = await avatarOnScreen(page);
    const lift = await touchDown(page, { x: self.x + 100, y: self.y + 60 });
    await page.waitForTimeout(700);
    expect(await isWalking(page)).toBe(false);
    await lift();
    await expect.poll(() => isWalking(page)).toBe(true);
  });
});
