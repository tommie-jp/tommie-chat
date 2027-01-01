/**
 * E2E テスト共通ヘルパー
 */
import type { Page } from "@playwright/test";

/** ログイン完了を示すコンソールメッセージ */
const LOGIN_DONE = /snd initPos/;
const LOGIN_TIMEOUT_MS = 30_000;

/**
 * action を実行し、それによるログインの完了を待つ。
 * 先に待ち受けを始めるので、action の途中で完了しても取り逃がさない。
 */
export async function waitForLogin(page: Page, action: () => Promise<unknown>): Promise<void> {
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

/** ブラウザ内の game.nakama.socket.rpc を呼び出す */
export async function callRpc<T>(page: Page, name: string, payload: object): Promise<T> {
  return await page.evaluate(async ({ name, payload }) => {
    const w = window as unknown as { game: { nakama: { socket: { rpc: (n: string, p: string) => Promise<{ payload?: string }> } } } };
    const result = await w.game.nakama.socket.rpc(name, JSON.stringify(payload));
    return JSON.parse(result.payload ?? "{}");
  }, { name, payload });
}
