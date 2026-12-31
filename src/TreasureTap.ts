import { Matrix, Vector3, type Scene } from "@babylonjs/core";

interface Point { x: number; z: number }

/** 箱の中心の高さと、箱を囲む円の半径 (マス) */
const CENTER_Y = 0.35;
const CHEST_RADIUS = 0.6;
/** 遠くて小さく見える箱も指で選べるよう、当たり判定の半径はこれより小さくしない (CSS px) */
const MIN_TAP_RADIUS_PX = 28;

/** 今のタップが (x, z) の箱に当たっていれば、箱の中心からのずれ (CSS px)。外れていれば null */
export function tapMissPx(scene: Scene, x: number, z: number): number | null {
    const camera = scene.activeCamera;
    if (!camera) return null;
    const engine = scene.getEngine();
    // scene.pointerX は CSS px なので、投影も描画の px ではなく CSS px で行う
    const pxScale = engine.getHardwareScalingLevel();
    const height = engine.getRenderHeight() * pxScale;
    const viewport = camera.viewport.toGlobal(engine.getRenderWidth() * pxScale, height);
    const center = new Vector3(x, CENTER_Y, z);
    const onScreen = Vector3.Project(center, Matrix.IdentityReadOnly, camera.getTransformationMatrix(), viewport);
    if (onScreen.z < 0 || onScreen.z > 1) return null; // カメラの後ろ
    const pxPerUnit = height / 2 / Math.tan(camera.fov / 2) / Vector3.Distance(camera.globalPosition, center);
    const miss = Math.hypot(onScreen.x - scene.pointerX, onScreen.y - scene.pointerY);
    return miss <= Math.max(MIN_TAP_RADIUS_PX, CHEST_RADIUS * pxPerUnit) ? miss : null;
}

/** 箱へ歩くときの行き先。箱に重ならないよう、from の側の隣のマス。もう隣にいれば from のまま */
export function besideChest(chest: Point, from: Point): Point {
    const dx = from.x - chest.x;
    const dz = from.z - chest.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= Math.SQRT2) return from;
    return { x: chest.x + Math.round(dx / distance), z: chest.z + Math.round(dz / distance) };
}
