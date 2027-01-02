import type { Ray } from "@babylonjs/core";

/** ブロックの高さ (マス)。地面に 1 段だけ置ける */
const BLOCK_HEIGHT = 1;

/**
 * ray が最初に当たるブロックまでの距離。maxDistance までに当たらなければ Infinity。
 * isBlock は、左下の角が (x, z) のマスにブロックがあるか。ray の向きの長さは 1 とする
 */
export function distanceToBlock({ origin, direction }: Ray, maxDistance: number, isBlock: (x: number, z: number) => boolean): number {
    const [low, high] = crossing(origin.y, direction.y, 0, BLOCK_HEIGHT);
    const end = Math.min(high, maxDistance);
    let distance = Math.max(low, 0);
    if (distance > end) return Infinity;
    let x = Math.floor(origin.x + direction.x * distance);
    let z = Math.floor(origin.z + direction.z * distance);
    // 光線が通るマスを、手前から 1 つずつ調べる
    while (distance <= end) {
        if (isBlock(x, z)) return distance;
        const nextX = nextBorder(origin.x, direction.x, x);
        const nextZ = nextBorder(origin.z, direction.z, z);
        distance = Math.min(nextX, nextZ);
        if (nextX <= nextZ) x += Math.sign(direction.x);
        else z += Math.sign(direction.z);
    }
    return Infinity;
}

/** 1 つの軸で、min から max までの間にいる区間 (距離の始まりと終わり) */
function crossing(from: number, step: number, min: number, max: number): [number, number] {
    if (step === 0) return from >= min && from <= max ? [-Infinity, Infinity] : [Infinity, -Infinity];
    const [a, b] = [(min - from) / step, (max - from) / step];
    return [Math.min(a, b), Math.max(a, b)];
}

/** 1 つの軸で、今のマス (cell) から出るまでの距離 */
function nextBorder(from: number, step: number, cell: number): number {
    return step === 0 ? Infinity : ((step > 0 ? cell + 1 : cell) - from) / step;
}
