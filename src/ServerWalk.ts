/**
 * 届いた位置へ着くまでの時間 (秒)。サーバーが送る間隔 (npc_move.go の npcMoveStep、0.3 秒) より長くし、
 * 次の知らせが 0.15 秒遅れても、途中で止まらないようにする
 */
const ARRIVE_SEC = 0.45;
/** これより離れていたら、歩かせずに移す */
const SNAP_DISTANCE = 6;

/** サーバーから間をおいて届く位置へ、なめらかに歩く途中の状態 */
export interface Walk {
    readonly x: number;
    readonly z: number;
    readonly toX: number;
    readonly toZ: number;
    readonly speed: number;
}

export const standAt = (x: number, z: number): Walk => ({ x, z, toX: x, toZ: z, speed: 0 });

/** 届いた位置へ向かわせる。離れすぎていれば、その場所に立たせる */
export function headTo(w: Walk, x: number, z: number): Walk {
    const dist = Math.hypot(x - w.x, z - w.z);
    return dist > SNAP_DISTANCE ? standAt(x, z) : { ...w, toX: x, toZ: z, speed: dist / ARRIVE_SEC };
}

/** deltaTime 秒だけ進める。もう着いていれば、同じ物を返す */
export function stepWalk(w: Walk, deltaTime: number): Walk {
    const dx = w.toX - w.x, dz = w.toZ - w.z;
    const dist = Math.hypot(dx, dz);
    if (dist === 0) return w;
    const ratio = Math.min(1, (w.speed * deltaTime) / dist);
    return ratio === 1 ? { ...w, x: w.toX, z: w.toZ } : { ...w, x: w.x + dx * ratio, z: w.z + dz * ratio };
}

/** これより遅ければ、止まっているとみなす (マス/秒) */
const MIN_WALK_SPEED = 0.1;
/** 止まってから、歩く絵をやめるまでの時間 (ms)。一瞬の途切れで足が止まらないようにする */
const STOP_DELAY_MS = 120;

/** 動きが止まってからの時間 (ms) を返す。動いていれば 0。画面の更新の速さ (60Hz や 120Hz) に左右されない */
export function stillTime(stillMs: number, distance: number, deltaMs: number): number {
    return distance * 1000 > MIN_WALK_SPEED * deltaMs ? 0 : stillMs + deltaMs;
}

export const isWalking = (stillMs: number): boolean => stillMs < STOP_DELAY_MS;
