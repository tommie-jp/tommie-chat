/**
 * テスト共通ヘルパー
 *
 * テスト中に作成したユーザーIDを収集し、テスト終了後に一括削除する。
 * ENABLE_TEST_RPC=true のサーバでのみ動作（本番では deleteUsers RPC が存在しない）。
 */
import { Client } from '@heroiclabs/nakama-js';

const HOST       = process.env.NAKAMA_HOST ?? '127.0.0.1';
const PORT       = process.env.NAKAMA_PORT ?? '7350';
const SERVER_KEY = process.env.NAKAMA_SERVER_KEY ?? 'tommie-chat';

/** テスト中に作成したユーザーIDを収集する配列 */
export const createdUserIds: string[] = [];

/** ユーザーIDを収集対象に追加する */
export function trackUserId(userId: string): void {
    createdUserIds.push(userId);
}

/** 1 秒あたりのログイン数。サーバーの MAX_LOGIN_RATE_PER_SEC (既定 50) より少なくする。0 は制限なし (全員同時) */
const LOGIN_RATE_PER_SEC = parseInt(process.env.LOGIN_RATE_PER_SEC ?? '40', 10);

/**
 * count 人をログインさせる。10 人までは 1 人ずつ、それより多いときは LOGIN_RATE_PER_SEC 人ずつ。
 * 失敗した人は理由を出して除く (呼び出し側が人数を確かめる)。
 */
export async function loginInBatches<T>(count: number, login: (index: number) => Promise<T>): Promise<T[]> {
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const players: T[] = [];
    if (count <= 10) {
        for (let i = 0; i < count; i++) {
            if (i > 0) await wait(50);
            players.push(await login(i));
        }
        return players;
    }
    const batchSize = LOGIN_RATE_PER_SEC > 0 ? LOGIN_RATE_PER_SEC : count;
    const errors = new Map<string, number>();
    for (let start = 0; start < count; start += batchSize) {
        if (start > 0) await wait(1000);
        const size = Math.min(batchSize, count - start);
        const results = await Promise.allSettled(Array.from({ length: size }, (_, i) => login(start + i)));
        for (const r of results) {
            if (r.status === 'fulfilled') { players.push(r.value); continue; }
            const msg = r.reason instanceof Error ? r.reason.message : JSON.stringify(r.reason);
            errors.set(msg, (errors.get(msg) ?? 0) + 1);
        }
        // doAll.sh が出力の途絶えを時間切れとみなさないよう、進み具合を出す
        if (count >= 100) console.log(`  接続中: ${players.length}/${count}人`);
    }
    for (const [msg, n] of errors) console.error(`ログイン失敗 ${n}人 (${batchSize}人/秒): ${msg}`);
    return players;
}

/** テストで作成したユーザーを一括削除（ENABLE_TEST_RPC=true 時のみ） */
export async function deleteCreatedUsers(): Promise<void> {
    if (createdUserIds.length === 0) return;
    try {
        const client = new Client(SERVER_KEY, HOST, PORT, false);
        const session = await client.authenticateCustom('__cleanup_tmp', true, '__cleanup_tmp');
        const socket = client.createSocket(false, false);
        await socket.connect(session, false);
        const allIds = [...createdUserIds, session.user_id!];
        for (let i = 0; i < allIds.length; i += 100) {
            const batch = allIds.slice(i, i + 100);
            try { await socket.rpc('deleteUsers', JSON.stringify({ userIds: batch })); } catch { /* 自分削除時はソケット切断 */ }
        }
        try { socket.disconnect(false); } catch { /* */ }
        console.log(`  ユーザー削除: ${createdUserIds.length}人`);
    } catch (e) {
        console.warn('  ユーザー削除スキップ:', e instanceof Error ? e.message : e);
    }
    createdUserIds.length = 0;
}
