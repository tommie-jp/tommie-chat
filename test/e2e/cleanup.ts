/**
 * E2E テストの後片付け
 *
 * テストがログインで作ったアカウントと、そのアカウントが作った部屋を消す。
 * 作ったアカウント自身でログインし直して、自分の物だけを消すので、ほかの人のデータには触れない。
 */

/** ブラウザが送ったデバイス認証の控え。同じ宛先と鍵で、もう一度ログインするために使う */
export interface TestLogin {
  origin: string;
  authorization: string;
  deviceId: string;
}

interface World {
  id: number;
  name: string;
  ownerUid: string;
}

/** gRPC の FAILED_PRECONDITION。部屋にまだ人がいる */
const CODE_ROOM_IN_USE = 9;
const ROOM_RETRY_COUNT = 20;
const ROOM_RETRY_INTERVAL_MS = 500;

export const AUTH_PATH = "/v2/account/authenticate/device";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** テストが作ったアカウントとして操作する */
class TestAccount {
  private readonly origin: string;
  private readonly token: string;

  constructor(origin: string, token: string) {
    this.origin = origin;
    this.token = token;
  }

  /** ログインし直す。アカウントがもうなければ null */
  static async login({ origin, authorization, deviceId }: TestLogin): Promise<TestAccount | null> {
    const res = await fetch(`${origin}${AUTH_PATH}?create=false`, {
      method: "POST",
      headers: { authorization, origin, "content-type": "application/json" },
      body: JSON.stringify({ id: deviceId }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`ログインできない (HTTP ${res.status})`);
    return new TestAccount(origin, ((await res.json()) as { token: string }).token);
  }

  private get userId(): string {
    return (JSON.parse(Buffer.from(this.token.split(".")[1], "base64url").toString()) as { uid: string }).uid;
  }

  private send(path: string, method: string, body?: string): Promise<Response> {
    return fetch(`${this.origin}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, origin: this.origin, "content-type": "application/json" },
      body,
    });
  }

  private rpc(name: string, payload: object): Promise<Response> {
    return this.send(`/v2/rpc/${name}`, "POST", JSON.stringify(JSON.stringify(payload)));
  }

  /** 自分が作った部屋を全部消し、消した数を返す */
  async deleteOwnRooms(): Promise<number> {
    const res = await this.rpc("getWorldList", {});
    if (!res.ok) throw new Error(`部屋の一覧を取れない (HTTP ${res.status})`);
    const { payload } = (await res.json()) as { payload: string };
    const { worlds = [] } = JSON.parse(payload) as { worlds?: World[] };
    const own = worlds.filter((w) => w.ownerUid === this.userId);
    for (const room of own) await this.deleteRoom(room);
    return own.length;
  }

  /** 画面を閉じても、サーバーが退室に気づくまでは消せないので、少し待ってやり直す */
  private async deleteRoom(room: World): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const res = await this.rpc("deleteRoom", { worldId: room.id });
      if (res.ok) return;
      const text = await res.text();
      const inUse = text.includes(`"code":${CODE_ROOM_IN_USE}`);
      if (!inUse || attempt >= ROOM_RETRY_COUNT) {
        throw new Error(`部屋「${room.name}」を消せない (HTTP ${res.status}): ${text}`);
      }
      await wait(ROOM_RETRY_INTERVAL_MS);
    }
  }

  async deleteSelf(): Promise<void> {
    const res = await this.send("/v2/account", "DELETE");
    if (!res.ok) throw new Error(`アカウントを消せない (HTTP ${res.status})`);
  }
}

/**
 * テストが作った部屋とアカウントを消す。
 * 失敗してもテストの合否は変えず、何が残ったかを警告に出す。
 */
export async function removeTestData(logins: TestLogin[]): Promise<{ rooms: number; accounts: number }> {
  let rooms = 0;
  let accounts = 0;
  for (const login of logins) {
    try {
      const account = await TestAccount.login(login);
      if (!account) continue;
      // 部屋を消せるのは持ち主だけなので、アカウントより先に消す
      rooms += await account.deleteOwnRooms();
      await account.deleteSelf();
      accounts++;
    } catch (e) {
      console.warn(`E2E の後片付けに失敗 (device=${login.deviceId}):`, e instanceof Error ? e.message : e);
    }
  }
  return { rooms, accounts };
}
