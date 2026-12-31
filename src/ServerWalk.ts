/** サーバーが位置を送る間隔 (秒)。npc_move.go の npcMoveStep より少し長くし、次が届く前に止まらないようにする */
const MOVE_INTERVAL_SEC = 0.35;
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
    return dist > SNAP_DISTANCE ? standAt(x, z) : { ...w, toX: x, toZ: z, speed: dist / MOVE_INTERVAL_SEC };
}

/** deltaTime 秒だけ進める。もう着いていれば、同じ物を返す */
export function stepWalk(w: Walk, deltaTime: number): Walk {
    const dx = w.toX - w.x, dz = w.toZ - w.z;
    const dist = Math.hypot(dx, dz);
    if (dist === 0) return w;
    const ratio = Math.min(1, (w.speed * deltaTime) / dist);
    return ratio === 1 ? { ...w, x: w.toX, z: w.toZ } : { ...w, x: w.x + dx * ratio, z: w.z + dz * ratio };
}
