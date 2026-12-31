import { describe, expect, test } from "vitest";
import { headTo, isWalking, standAt, stepWalk, stillTime } from "../src/ServerWalk";

/** 0.3 秒おき (前後に lateSec ずれる) に届く位置へ 10 秒歩き、足が止まったフレームの数を返す */
function stalls(speed: number, fps: number, lateSec: number): number {
    let walk = standAt(0, 0), sent = 1, next = 0.3, stillMs = 0, count = 0;
    for (let t = 0; t < 11; t += 1 / fps) {
        if (t >= next) {
            walk = headTo(walk, Math.round(speed * 0.3 * sent * 100) / 100, 0);
            sent++;
            next = 0.3 * sent + (sent % 2 ? lateSec : -lateSec);
        }
        const before = walk.x;
        walk = stepWalk(walk, 1 / fps);
        stillMs = stillTime(stillMs, walk.x - before, 1000 / fps);
        if (t > 1 && (stillMs > 0 || !isWalking(stillMs))) count++;
    }
    return count;
}

describe("サーバーから届く位置への歩き", () => {
    test.each([[0.7, 60], [0.7, 120], [1.5, 60], [1.5, 120]])("毎秒 %s マス・%s Hz で、知らせが遅れても止まらない", (speed, fps) => {
        expect(stalls(speed, fps, 0)).toBe(0);
        expect(stalls(speed, fps, 0.05)).toBe(0);
    });

    test("離れた場所へは、歩かずに移す", () => {
        expect(headTo(standAt(0, 0), 7, 0)).toEqual(standAt(7, 0));
    });
});

test("止まったら、少し待ってから歩く絵をやめる", () => {
    const short = stillTime(0, 0, 100);
    expect(isWalking(short)).toBe(true);
    expect(isWalking(stillTime(short, 0, 100))).toBe(false);
    expect(stillTime(short, 0.05, 100)).toBe(0);
});
