import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3, type Scene } from "@babylonjs/core";

/** 弾が届くまでの時間 (ms) */
export const MAGIC_FLIGHT_MS = 300;
const DIAMETER = 0.35;
/** 弾の高さ (マス)。体の中ほど */
const FLIGHT_Y = 1.0;

interface Point { x: number; z: number }

let material: StandardMaterial | null = null;

/** 魔法の弾を from から to へ飛ばす。to は飛ぶ間も動く相手に合わせて、毎フレーム尋ねる */
export function shootMagicBolt(scene: Scene, from: Point, to: () => Point | null): void {
    if (!material) {
        material = new StandardMaterial("magicBoltMat", scene);
        material.emissiveColor = new Color3(0.45, 0.75, 1);
        material.disableLighting = true;
        material.fogEnabled = false;
    }
    const bolt: Mesh = MeshBuilder.CreateSphere("magicBolt", { diameter: DIAMETER, segments: 8 }, scene);
    bolt.material = material;
    bolt.isPickable = false;
    const start = new Vector3(from.x, FLIGHT_Y, from.z);
    bolt.position.copyFrom(start);
    const startedAt = performance.now();
    const observer = scene.onBeforeRenderObservable.add(() => {
        const ratio = (performance.now() - startedAt) / MAGIC_FLIGHT_MS;
        const goal = to();
        if (ratio >= 1 || !goal) {
            scene.onBeforeRenderObservable.remove(observer);
            bolt.dispose(); // 材質は使い回す
            return;
        }
        Vector3.LerpToRef(start, new Vector3(goal.x, FLIGHT_Y, goal.z), ratio, bolt.position);
    });
}
