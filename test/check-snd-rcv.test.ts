/**
 * check-snd-rcv.py (snd/rcv 整合性チェック) の時刻の扱いの検証。サーバー不要。
 *
 * クライアントのログは実行した機械の時刻、サーバーのログは常に UTC (server_time.go の logf) で書かれる。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, 'check-snd-rcv.py');

let dir = '';
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'check-snd-rcv-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function runCheck(timeZone: string, clientTime: string, serverTime: string) {
    const clientLog = join(dir, 'client.log');
    const serverLog = join(dir, 'server.log');
    writeFileSync(clientLog, `[solo1] ${clientTime} snd Login username: solo1\n`);
    writeFileSync(serverLog, `${serverTime} rcv login/custom uid=de2c9ef6()\n`);
    const result = spawnSync('python3', [SCRIPT, clientLog, serverLog], {
        encoding: 'utf8',
        env: { ...process.env, TZ: timeZone, PYTHONDONTWRITEBYTECODE: '1' },
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
}

describe('check-snd-rcv.py の時刻', () => {
    it('日本時間の機械では、9 時間遅れて見える UTC のサーバーのログを対応づける', () => {
        const { status, output } = runCheck('Asia/Tokyo', '23:33:01.7', '2027-01-01T14:33:01.823Z');
        expect(output).toContain('matched=1/1');
        expect(status).toBe(0);
    });

    it('UTC の機械では、同じ時刻のログを対応づける', () => {
        const { status, output } = runCheck('UTC', '14:33:01.7', '2027-01-01T14:33:01.823Z');
        expect(output).toContain('matched=1/1');
        expect(status).toBe(0);
    });

    it('時間の窓を超えて遅れたログは、対応づけない', () => {
        const { status, output } = runCheck('Asia/Tokyo', '23:33:01.7', '2027-01-01T14:33:09.000Z');
        expect(output).toContain('matched=0/1');
        expect(status).not.toBe(0);
    });
});
