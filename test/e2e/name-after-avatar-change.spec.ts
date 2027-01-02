/**
 * 名前を決めたあとにアバターを変えても、先の名前が相手の画面に残ることの検証
 *
 * 後から入った人は、先にいた人のプロフィールを取り寄せて控えておく。
 * 名前の変更でこの控えが古いままだと、アバターを変えたときに名札がユーザー ID に戻る。
 */
import type { Page } from "@playwright/test";
import { expect, openAndLogin, test } from "./helpers";

const DISPLAY_NAME = "Claude001";
const NEW_AVATAR_URL = "/avatars/001-pipo-nekonin006.png";

interface NameTagTexture { getDescendants(): { text?: string }[] }
interface AvatarRoot { getChildMeshes(): { name: string; material: { emissiveTexture: NameTagTexture } | null }[] }
interface GameWindow {
  game: {
    nakama: { selfSessionId: string | null; sendAvatarChange(url: string, charCol: number, charRow: number): Promise<void> };
    remoteAvatars: Map<string, AvatarRoot>;
  };
}

const getSessionId = (page: Page): Promise<string | null> =>
  page.evaluate(() => (window as unknown as GameWindow).game.nakama.selfSessionId);

/** page の画面で、sessionId の人の名札に出ている文字 */
const readNameTag = (page: Page, sessionId: string): Promise<string> =>
  page.evaluate((sid) => {
    const avatar = (window as unknown as GameWindow).game.remoteAvatars.get(sid);
    const tag = avatar?.getChildMeshes().find((mesh) => mesh.name.startsWith("sprNameTag_"));
    return (tag?.material?.emissiveTexture.getDescendants() ?? []).map((control) => control.text ?? "").join("");
  }, sessionId);

test("名前を決めてからアバターを変えても、相手の画面の名札に名前が残る", async ({ page, browser }) => {
  // Arrange: 本人が先に入り、相手が後から入って本人のプロフィールを控える
  await openAndLogin(page);
  const sessionId = await getSessionId(page);
  if (!sessionId) throw new Error("本人のセッション ID がありません");
  const otherContext = await browser.newContext();
  try {
    const otherPage = await otherContext.newPage();
    const profileReceived = otherPage.waitForEvent("console", (msg) => msg.text().includes(`profile sid=${sessionId.slice(0, 8)}`));
    await openAndLogin(otherPage);
    await profileReceived;

    await page.evaluate((name) => {
      const input = document.getElementById("displayNameInput") as HTMLInputElement;
      input.value = name;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("displayNameBtn")?.click();
    }, DISPLAY_NAME);
    await expect.poll(() => readNameTag(otherPage, sessionId)).toContain(DISPLAY_NAME);

    // Act
    const avatarRecreated = otherPage.waitForEvent("console", (msg) =>
      msg.text().includes(`createAvatar id=${sessionId}`) && msg.text().includes(NEW_AVATAR_URL));
    await page.evaluate((url) => (window as unknown as GameWindow).game.nakama.sendAvatarChange(url, 0, 0), NEW_AVATAR_URL);
    await avatarRecreated;

    // Assert: 名札の作り直しが落ち着いてから見る
    await otherPage.waitForTimeout(500);
    expect(await readNameTag(otherPage, sessionId)).toContain(DISPLAY_NAME);
  } finally {
    await otherContext.close();
  }
});
