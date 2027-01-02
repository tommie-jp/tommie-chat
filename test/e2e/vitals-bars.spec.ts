/**
 * E2E テスト: 頭の上の HP と MP の棒。魔法を撃つと自分とほかの人の画面に出て、設定で常に出すこともできる
 */
import type { Page } from "@playwright/test";
import { expect, openAndLogin, test } from "./helpers";

interface Levels { hp: number; mp: number | null }
interface GameWindow {
  game: {
    scene: { getMeshByName(name: string): { thinInstanceCount: number; isVisible: boolean } | null };
    nakama: {
      selfSessionId: string;
      sendInitPos(x: number, z: number, ry: number, url: string, col: number, row: number): Promise<void>;
      sendMagic(id: string): Promise<void>;
    };
    playerBox: { position: { x: number; z: number } };
    playerTextureUrl: string;
    aoiManager: { updateAOI(): void };
    remoteAvatars: Map<string, unknown>;
    zombieSystem: { zombies: Map<string, { hp: number; walk: { x: number; z: number } }> };
    vitalsBars: { states: Map<string, { target: Levels }> };
  };
}

/** 画面に描いている四角の数 (1 人につき、地の板・HP・MP の 3 枚。ゾンビは MP がないので 2 枚) */
const rectCount = (page: Page): Promise<number> => page.evaluate(() => {
  const bars = (window as unknown as GameWindow).game.scene.getMeshByName("vitalsBars");
  return bars?.isVisible ? bars.thinInstanceCount : 0;
});

const levelsOf = (page: Page, id: string): Promise<Levels | null> => page.evaluate((id) =>
  (window as unknown as GameWindow).game.vitalsBars.states.get(id)?.target ?? null, id);

/** いちばん端のゾンビから、ほかのゾンビのいない向きへ distance マス離れた所へ移る。魔法は届き、ゾンビは気づかない */
async function standNearZombie(page: Page, distance: number): Promise<string> {
  // 前のテストで倒れていれば、30 秒で戻る
  await page.waitForFunction(() => [...(window as unknown as GameWindow).game.zombieSystem.zombies.values()].some(({ hp }) => hp > 0), null, { timeout: 35_000 });
  return page.evaluate(async (distance) => {
    const { game } = window as unknown as GameWindow;
    const all = [...game.zombieSystem.zombies].map(([id, { hp, walk }]) => ({ id, hp, x: walk.x, z: walk.z }));
    const middle = { x: all.reduce((sum, { x }) => sum + x, 0) / all.length, z: all.reduce((sum, { z }) => sum + z, 0) / all.length };
    const far = all.map((zombie) => ({ ...zombie, away: Math.hypot(zombie.x - middle.x, zombie.z - middle.z) }));
    const edge = far.filter(({ hp }) => hp > 0).reduce((a, b) => (b.away > a.away ? b : a));
    const x = edge.x + (edge.x - middle.x) / edge.away * distance;
    const z = edge.z + (edge.z - middle.z) / edge.away * distance;
    Object.assign(game.playerBox.position, { x, z });
    game.aoiManager.updateAOI();
    await game.nakama.sendInitPos(x, z, 0, game.playerTextureUrl, 0, 0);
    return edge.id;
  }, distance);
}

test("魔法を撃つと、自分とほかの人の画面に棒が出る", async ({ page, browser }) => {
  await openAndLogin(page);
  const otherContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const other = await otherContext.newPage();
    await openAndLogin(other);
    const zombieId = await standNearZombie(page, 7);
    await standNearZombie(other, 8);
    const casterId = await page.evaluate(() => (window as unknown as GameWindow).game.nakama.selfSessionId);
    await other.waitForFunction((id) => (window as unknown as GameWindow).game.remoteAvatars.has(id), casterId);
    expect(await levelsOf(other, casterId)).toBeNull(); // 満タンの人の分は届かない
    const zombieHp = (): Promise<number> => other.evaluate((id) => (window as unknown as GameWindow).game.zombieSystem.zombies.get(id)!.hp, zombieId);
    const hpBefore = await zombieHp();

    await page.evaluate((id) => (window as unknown as GameWindow).game.nakama.sendMagic(id), zombieId);
    await expect.poll(async () => (await levelsOf(page, "__self__"))?.mp).toBeLessThan(1);
    await expect.poll(async () => (await levelsOf(other, casterId))?.mp).toBe(0.9);
    await expect.poll(() => rectCount(other)).toBeGreaterThanOrEqual(3);
    expect(await zombieHp()).toBe(hpBefore - 10);
    await other.screenshot({ path: "test/ss/vitals-bars-other.png" });
    await page.screenshot({ path: "test/ss/vitals-bars-self.png" });

    // MP は 1 秒に 1 戻る。満タンに戻ったことも届く
    await expect.poll(async () => (await levelsOf(other, casterId))?.mp, { timeout: 20_000 }).toBe(1);
  } finally {
    await otherContext.close();
  }
});

test("設定で常に出すようにでき、読み込み直しても残る", async ({ page }) => {
  await openAndLogin(page);
  expect(await rectCount(page)).toBe(0);
  const toggle = page.locator("#settings-vitals-bars-toggle");
  await expect(toggle).toHaveText("OFF");
  await page.evaluate(() => document.getElementById("menu-settings")?.click());
  await toggle.click();
  await expect(toggle).toHaveText("ON");
  await expect.poll(() => rectCount(page)).toBeGreaterThan(0);
  await page.screenshot({ path: "test/ss/vitals-bars-always.png" });
  await openAndLogin(page);
  await expect(toggle).toHaveText("ON");
  await expect.poll(() => rectCount(page)).toBeGreaterThan(0);
});
