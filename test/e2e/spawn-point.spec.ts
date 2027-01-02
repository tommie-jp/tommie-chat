/**
 * E2E テスト: 初めに立つ場所。原点ではなく、人ごとに決まった場所に出る
 */
import type { Page } from "@playwright/test";
import { enterOwnRoom, expect, openAndLogin, test } from "./helpers";
import { spawnPointOf, type SpawnPoint } from "../../src/SpawnPoint";

interface GameWindow {
  game: {
    currentUserId: string;
    nakama: { onDied?: () => void };
    playerBox: { position: { x: number; z: number } };
    remoteAvatars: Map<string, { position: { x: number; z: number } }>;
  };
}

const positionOf = (page: Page): Promise<SpawnPoint> => page.evaluate(() => {
  const { x, z } = (window as unknown as GameWindow).game.playerBox.position;
  return { x, z };
});

const walkAway = (page: Page): Promise<void> => page.evaluate(() => {
  Object.assign((window as unknown as GameWindow).game.playerBox.position, { x: 30, z: 30 });
});

test("ログイン・倒れたとき・部屋に入ったときに、自分の場所に立つ", async ({ page }) => {
  await openAndLogin(page);
  const mine = spawnPointOf(await page.evaluate(() => (window as unknown as GameWindow).game.currentUserId));
  expect(mine).not.toEqual({ x: 0, z: 0 });
  expect(await positionOf(page)).toEqual(mine);

  await walkAway(page);
  await page.evaluate(() => (window as unknown as GameWindow).game.nakama.onDied?.());
  expect(await positionOf(page)).toEqual(mine);

  await walkAway(page);
  await enterOwnRoom(page);
  expect(await positionOf(page)).toEqual(mine);
});

test("ほかの人の画面にも、ずれた場所で映る", async ({ page, browser }) => {
  await openAndLogin(page);
  const mine = await positionOf(page);
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await openAndLogin(other);
    await expect.poll(() => other.evaluate(({ x, z }) =>
      [...(window as unknown as GameWindow).game.remoteAvatars.values()]
        .some(({ position }) => Math.hypot(position.x - x, position.z - z) < 0.1), mine)).toBe(true);
    await other.screenshot({ path: "test/ss/spawn-point.png" });
  } finally {
    await otherContext.close();
  }
});
