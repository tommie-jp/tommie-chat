import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { removeTestData, type TestLogin } from './e2e/cleanup';

const LOGIN: TestLogin = { origin: 'http://localhost:3100', authorization: 'Basic xxx', deviceId: 'device-1' };
const TOKEN = `h.${Buffer.from(JSON.stringify({ uid: 'me' })).toString('base64url')}.s`;
const WORLDS = [
    { id: 0, name: 'main', ownerUid: '' },
    { id: 1, name: 'ほかの人の部屋', ownerUid: 'other' },
    { id: 5, name: 'e2e_room_1', ownerUid: 'me' },
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** 送られた要求を「メソッド パス 本文」で記録する、にせのサーバー */
function fakeServer(deleteRoom: () => Response, authenticate = () => json({ token: TOKEN })) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
        const path = url.replace(LOGIN.origin, '');
        calls.push(`${init.method} ${path}${path.includes('deleteRoom') ? ` ${JSON.parse(init.body as string)}` : ''}`);
        if (path.includes('authenticate')) return authenticate();
        if (path.endsWith('getWorldList')) return json({ payload: JSON.stringify({ worlds: WORLDS }) });
        if (path.endsWith('deleteRoom')) return deleteRoom();
        return json({});
    }));
    return calls;
}

describe('E2E の後片付け', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    async function run() {
        const result = removeTestData([LOGIN]);
        await vi.runAllTimersAsync();
        return result;
    }

    test('自分が作った部屋だけを消してから、自分のアカウントを消す', async () => {
        const calls = fakeServer(() => json({}));
        expect(await run()).toEqual({ rooms: 1, accounts: 1 });
        expect(calls).toEqual([
            'POST /v2/account/authenticate/device?create=false',
            'POST /v2/rpc/getWorldList',
            'POST /v2/rpc/deleteRoom {"worldId":5}',
            'DELETE /v2/account',
        ]);
    });

    test('部屋にまだ人がいたら、いなくなるまでやり直す', async () => {
        let left = 2;
        const calls = fakeServer(() => (left-- > 0 ? json({ code: 9 }, 400) : json({})));
        expect(await run()).toEqual({ rooms: 1, accounts: 1 });
        expect(calls.filter((c) => c.includes('deleteRoom'))).toHaveLength(3);
    });

    test('部屋を消せなければ、持ち主のアカウントは残して警告を出す', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const calls = fakeServer(() => json({ code: 7 }, 403));
        expect(await run()).toEqual({ rooms: 0, accounts: 0 });
        expect(calls).not.toContain('DELETE /v2/account');
        expect(warn).toHaveBeenCalledOnce();
    });

    test('アカウントがもうなければ、何もしない', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const calls = fakeServer(() => json({}), () => json({ code: 5 }, 404));
        expect(await run()).toEqual({ rooms: 0, accounts: 0 });
        expect(calls).toHaveLength(1);
        expect(warn).not.toHaveBeenCalled();
    });
});
