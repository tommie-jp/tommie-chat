/**
 * E2E テスト共通ヘルパー
 */
import { test as base, type Page, type Request } from "@playwright/test";
import { AUTH_PATH, removeTestData, type TestLogin } from "./cleanup";

export { expect } from "@playwright/test";

/** ログイン完了を示すコンソールメッセージ */
const LOGIN_DONE = /snd initPos/;
const LOGIN_TIMEOUT_MS = 30_000;

/** いまのテストがログインに使ったデバイス ID と宛先 (デバイス ID ごとに 1 つ) */
const testLogins = new Map<string, TestLogin>();

/** ログインの要求を見て、後片付けのために控える。途中で失敗したテストの分も残らず拾える */
function recordLogin(request: Request): void {
  const url = new URL(request.url());
  if (url.pathname !== AUTH_PATH) return;
  const { id } = request.postDataJSON() as { id: string };
  testLogins.set(id, { origin: url.origin, authorization: request.headers().authorization, deviceId: id });
}

/** どのテストでも、画面を閉じたあとに、作った部屋とアカウントを消す。spec はこの test を使う */
export const test = base.extend<{ cleanup: void }>({
  cleanup: [async ({}, use) => {
    await use();
    const logins = [...testLogins.values()];
    testLogins.clear();
    await removeTestData(logins);
  }, { auto: true, timeout: 30_000 }],
});

/**
 * action を実行し、それによるログインの完了を待つ。
 * 先に待ち受けを始めるので、action の途中で完了しても取り逃がさない。
 */
export async function waitForLogin(page: Page, action: () => Promise<unknown>): Promise<void> {
  page.off("request", recordLogin);
  page.on("request", recordLogin);
  await Promise.all([
    page.waitForEvent("console", {
      predicate: (msg) => LOGIN_DONE.test(msg.text()),
      timeout: LOGIN_TIMEOUT_MS,
    }),
    action(),
  ]);
}

/** 初回のログインで操作を覆う物を閉じる。「表示名を設定」は「スキップ」を、大きく出た掲示板は「閉じる」を押す */
export async function dismissLoginDialogs(page: Page): Promise<void> {
  const nameDialog = page.locator(".dn-modal:not(.board-modal)");
  await page.addLocatorHandler(nameDialog, async () => {
    await nameDialog.locator("button.cancel").click();
  });
  const board = page.locator(".board-modal");
  await page.addLocatorHandler(board, async () => {
    await board.locator(".board-modal-close").click();
  });
}

/** ページを開き、自動ログインの完了まで待つ */
export async function openAndLogin(page: Page, url = "/"): Promise<void> {
  await dismissLoginDialogs(page);
  await waitForLogin(page, () => page.goto(url));
}

/** 一辺 size チャンクの部屋を作って、そこへ移る */
export async function enterOwnRoom(page: Page, size = 2): Promise<void> {
  const roomName = `e2e_ground_${Date.now()}`;
  const answers = [roomName, String(size)]; // 部屋名、サイズの順に聞かれる
  page.on("dialog", (dialog) => dialog.accept(answers.shift()));
  await page.evaluate(() => document.getElementById("menu-rooms")?.click());
  await page.locator("#room-create-btn").click();
  const row = page.locator("#room-list-tbody > tr", { hasText: roomName });
  await waitForLogin(page, () => row.click());
}

/** ブラウザ内の game.nakama.socket.rpc を呼び出す */
export async function callRpc<T>(page: Page, name: string, payload: object): Promise<T> {
  return await page.evaluate(async ({ name, payload }) => {
    const w = window as unknown as { game: { nakama: { socket: { rpc: (n: string, p: string) => Promise<{ payload?: string }> } } } };
    const result = await w.game.nakama.socket.rpc(name, JSON.stringify(payload));
    return JSON.parse(result.payload ?? "{}");
  }, { name, payload });
}
