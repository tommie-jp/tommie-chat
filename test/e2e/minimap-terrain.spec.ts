/**
 * E2E テスト: ミニマップに、地面のタイル (道・川) と飾り (木・建物など) が描かれる
 *
 * 最初の部屋に入り、開始地点のまわりの区画を描かせて、草でない色があることを確かめる。
 * 自分の部屋では、道を敷いたり消したりすると、その所だけが描き変わることを確かめる。
 * 見た目は、test/ss/ の画面写真で確かめられる。
 */
import type { Page } from "@playwright/test";
import { enterOwnRoom, expect, openAndLogin, test } from "./helpers";

/** 開始地点 (部屋のまん中) に接する 4 つの区画を描いて、色ごとの画素の数を返す。色は #rrggbb */
function paintAroundStart(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const REGION = 64; // MinimapTerrain の MAP_REGION
    const { minimapTerrain: terrain } = (window as unknown as {
      game: { minimapTerrain: { layout(): number; paintRegion(region: number, out: Uint32Array): void } };
    }).game;
    const side = Math.ceil(terrain.layout() / REGION);
    const counts: Record<string, number> = {};
    const out = new Uint32Array(REGION * REGION);
    for (const [u, v] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      terrain.paintRegion((side / 2 + v) * side + side / 2 + u, out);
      for (const pixel of out) {
        const color = "#" + [pixel & 0xff, (pixel >> 8) & 0xff, (pixel >> 16) & 0xff].map((value) => value.toString(16).padStart(2, "0")).join("");
        counts[color] = (counts[color] ?? 0) + 1;
      }
    }
    return counts;
  });
}

const GRASS = "#4a7a3a";
const rgbOf = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

test("ミニマップに、道と飾りが描かれる", async ({ page, baseURL }, testInfo) => {
  // 画面写真で見やすいよう、ミニマップを大きくしておく
  await page.context().addCookies([{ name: "mmSize", value: "400", url: baseURL! }]);
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" && /Minimap/.test(message.text())) warnings.push(message.text());
  });
  await openAndLogin(page);
  await expect(page.locator("#minimap-container")).toBeVisible();

  // 形と絵の読み込みが終わると、草のほかに、道の色と、木などの色が出る
  await expect.poll(async () => Object.keys(await paintAroundStart(page)).length, { timeout: 20_000 }).toBeGreaterThan(20);
  const counts = await paintAroundStart(page);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  expect(counts[GRASS]).toBeGreaterThan(total / 2); // 大半は草のまま
  const others = Object.entries(counts).filter(([color]) => color !== GRASS);
  const isDirt = ([r, g, b]: number[]) => r > 150 && g > 150 && b < 140; // 道は黄色っぽい土の色
  const isLeaf = ([r, g, b]: number[]) => g > r && g > b && g > 140; // 木の葉は、草より明るい緑
  expect(others.filter(([color]) => isDirt(rgbOf(color))).reduce((sum, [, count]) => sum + count, 0)).toBeGreaterThan(20);
  expect(others.filter(([color]) => isLeaf(rgbOf(color))).reduce((sum, [, count]) => sum + count, 0)).toBeGreaterThan(20);
  expect(warnings).toEqual([]);

  // 初めて開いた画面では、パネルがミニマップに重なるので隠す
  await page.addStyleTag({ content: "#chat-history-panel, #user-list-panel, #server-settings-panel, #server-log-panel, #ping-panel, #debug-overlay { display: none !important; }" });
  await page.waitForTimeout(1000); // 下絵を描き終えて、画面に出るまで
  await page.screenshot({ path: `test/ss/minimap-terrain-full-${testInfo.project.name}.png` });
  await page.locator("#minimap-container").screenshot({ path: `test/ss/minimap-terrain-${testInfo.project.name}.png` });
});

test("自分の部屋で道を敷くと、ミニマップのその所だけが描き変わる", async ({ page }) => {
  await openAndLogin(page);
  await enterOwnRoom(page);
  /** タイル (1, 1) の中の 1 マス。部屋 (一辺 32 マス) の北西の角から、右へ 10、下へ 22 */
  const colorAt = async () => {
    const counts = await page.evaluate(() => {
      const { minimapTerrain: terrain } = (window as unknown as { game: { minimapTerrain: { paintRegion(region: number, out: Uint32Array): void } } }).game;
      const out = new Uint32Array(64 * 64);
      terrain.paintRegion(0, out);
      return { inside: out[22 * 64 + 10], outside: out[2 * 64 + 2] };
    });
    const hex = (pixel: number) => "#" + [pixel & 0xff, (pixel >> 8) & 0xff, (pixel >> 16) & 0xff].map((value) => value.toString(16).padStart(2, "0")).join("");
    return { inside: hex(counts.inside), outside: hex(counts.outside) };
  };
  /** タイル (0, 0)〜(2, 2) の 3×3 枚を、kind の種類で敷く。まん中の (1, 1) は、全部が道になる */
  const fill = (kind: number) => page.evaluate(async (kind) => {
    const { game } = window as unknown as {
      game: { currentWorldId: number; nakama: { fillGroundTiles(worldId: number, from: object, to: object, kind: number): Promise<{ result: string }> } };
    };
    return (await game.nakama.fillGroundTiles(game.currentWorldId, { x: 0, z: 0 }, { x: 2, z: 2 }, kind)).result;
  }, kind);

  expect(await colorAt()).toEqual({ inside: GRASS, outside: GRASS });
  expect(await fill(1)).toBe("ok"); // 道
  await expect.poll(async () => (await colorAt()).inside, { timeout: 10_000 }).not.toBe(GRASS);
  const path = await colorAt();
  const [r, g, b] = rgbOf(path.inside);
  expect(r > 150 && g > 150 && b < 140).toBe(true); // 黄色っぽい土の色
  expect(path.outside).toBe(GRASS);

  expect(await fill(2)).toBe("ok"); // 川
  await expect.poll(async () => rgbOf((await colorAt()).inside)[2], { timeout: 10_000 }).toBeGreaterThan(200); // 水の青

  expect(await fill(0)).toBe("ok"); // 消す
  await expect.poll(async () => (await colorAt()).inside, { timeout: 10_000 }).toBe(GRASS);
});
