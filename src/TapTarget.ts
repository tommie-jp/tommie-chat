import { Matrix, Vector3, type Scene } from "@babylonjs/core";

interface Point { x: number; z: number }

/** タップの的。中心の高さと、囲む円の半径 (マス) */
interface TapTarget { centerY: number; radius: number }
export const CHEST_TARGET: TapTarget = { centerY: 0.35, radius: 0.6 };
export const ZOMBIE_TARGET: TapTarget = { centerY: 1.0, radius: 1.0 };
/** 遠くて小さく見える物も指で選べるよう、当たり判定の半径はこれより小さくしない (CSS px) */
const MIN_TAP_RADIUS_PX = 28;

/** いつもカメラの方を向いている絵 (アバター)。幅と高さはマス */
export interface Billboard { center: Vector3; width: number; height: number }

/** 今のタップが (x, z) の的に当たっていれば、中心からのずれ (CSS px)。外れていれば null */
export function tapMissPx(scene: Scene, target: TapTarget, x: number, z: number): number | null {
    const offset = pointerOffset(scene, new Vector3(x, target.centerY, z));
    if (!offset) return null;
    const miss = Math.hypot(offset.x, offset.y);
    return miss <= Math.max(MIN_TAP_RADIUS_PX, target.radius * offset.pxPerUnit) ? miss : null;
}

/** 今のタップ (またはマウス) が、絵の四角の中にあるか */
export function isTapOnBillboard(scene: Scene, { center, width, height }: Billboard): boolean {
    const offset = pointerOffset(scene, center);
    if (!offset) return false;
    return Math.abs(offset.x) <= width / 2 * offset.pxPerUnit && Math.abs(offset.y) <= height / 2 * offset.pxPerUnit;
}

/** 画面に映った center から、タップした所までのずれ (CSS px) と、そこでの 1 マスの大きさ。カメラの後ろなら null */
function pointerOffset(scene: Scene, center: Vector3): { x: number; y: number; pxPerUnit: number } | null {
    const at = screenPoint(scene, center);
    return at && { x: scene.pointerX - at.x, y: scene.pointerY - at.y, pxPerUnit: at.pxPerUnit };
}

/** center が画面のどこに映るか (CSS px。scene.pointerX と同じ測り方) と、そこでの 1 マスの大きさ。カメラの後ろなら null */
export function screenPoint(scene: Scene, center: Vector3): { x: number; y: number; pxPerUnit: number } | null {
    const camera = scene.activeCamera;
    if (!camera) return null;
    const engine = scene.getEngine();
    // scene.pointerX は CSS px なので、投影も描画の px ではなく CSS px で行う
    const pxScale = engine.getHardwareScalingLevel();
    const height = engine.getRenderHeight() * pxScale;
    const viewport = camera.viewport.toGlobal(engine.getRenderWidth() * pxScale, height);
    const onScreen = Vector3.Project(center, Matrix.IdentityReadOnly, camera.getTransformationMatrix(), viewport);
    if (onScreen.z < 0 || onScreen.z > 1) return null; // カメラの後ろ
    const pxPerUnit = height / 2 / Math.tan(camera.fov / 2) / Vector3.Distance(camera.globalPosition, center);
    return { x: onScreen.x, y: onScreen.y, pxPerUnit };
}

/** 箱へ歩くときの行き先。箱に重ならないよう、from の側の隣のマス。もう隣にいれば from のまま */
export function besideChest(chest: Point, from: Point): Point {
    const dx = from.x - chest.x;
    const dz = from.z - chest.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= Math.SQRT2) return from;
    return { x: chest.x + Math.round(dx / distance), z: chest.z + Math.round(dz / distance) };
}

/** target から gap マス手前の所。from の側に取る */
export function approach(target: Point, from: Point, gap: number): Point {
    const dx = from.x - target.x;
    const dz = from.z - target.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= gap) return from;
    return { x: target.x + dx / distance * gap, z: target.z + dz / distance * gap };
}
