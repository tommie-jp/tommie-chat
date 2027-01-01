import { Vector3, type Material, type Mesh, type Nullable, type Observer, type Ray, type Scene } from "@babylonjs/core";
import { createKitMaterial } from "./KitShapes";
import { NatureKitView, TOWN_URL } from "./NatureKitView";
import { hidesPoint, type SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** アバターを隠す建物の濃さ (1 で元のまま)。アバターがはっきり見え、建物の形も分かる濃さ */
export const FADED_VISIBILITY = 0.3;
/** 元の濃さから、いちばん薄くなるまでの時間 */
const FADE_MS = 250;
/** 隠れていないかを調べる間隔 */
const CHECK_INTERVAL_MS = 100;
/** アバターの体の、隠れていないかを調べる高さ (マス)。身長は 1.8 マス */
const BODY_HEIGHT = 0.9;
const HEAD_HEIGHT = 1.5;
/** 体の左右の端までの幅 (マス)。壁の端から半分だけ見えるときも、隠れたことにする */
const HALF_WIDTH = 0.5;
/** 半透明の物を描く順 (Babylon.js の初期値) */
const DEFAULT_ALPHA_INDEX = Number.MAX_VALUE;
/** ほかの半透明の物より後。先に描くと、先描きした手前の壁に負けて、裏にいる人の名札と吹き出しが消える */
const DRAWN_LAST = Infinity;

/** 町の建物。カメラと自分のアバターの間に入った建物を、薄くして透かす。薄くするのは 1 軒ずつなので、まとめずに描く */
export class TownView implements SceneryModelView {
    private readonly models: NatureKitView;
    private readonly fadedMaterial: Material;
    private solidMaterial: Nullable<Material> = null;
    private observer: Nullable<Observer<Scene>> = null;
    private hiding: ReadonlySet<Mesh> = new Set();
    private untilCheck = 0;

    constructor(private readonly scene: Scene, private readonly playerPosition: () => Vector3) {
        this.models = new NatureKitView(scene, TOWN_URL, null);
        this.fadedMaterial = createKitMaterial(scene, "townFaded");
        this.fadedMaterial.needDepthPrePass = true; // いちばん手前の面だけを描く。ないと、裏の壁や屋根が重なって見える
    }

    async set(items: readonly SceneryItem[]): Promise<void> {
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = items.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.update(this.scene.getEngine().getDeltaTime())) : null;
        this.untilCheck = 0;
        await this.models.set(items);
    }

    pick(ray: Ray): SceneryHit | null {
        return this.models.pick(ray);
    }

    private update(deltaMs: number): void {
        this.untilCheck -= deltaMs;
        if (this.untilCheck <= 0) {
            this.untilCheck = CHECK_INTERVAL_MS;
            this.hiding = this.findHiding();
        }
        const step = (1 - FADED_VISIBILITY) * deltaMs / FADE_MS;
        for (const { mesh } of this.models.parts) this.fade(mesh, this.hiding.has(mesh) ? -step : step);
    }

    private fade(mesh: Mesh, step: number): void {
        const visibility = Math.min(1, Math.max(FADED_VISIBILITY, mesh.visibility + step));
        if (visibility === mesh.visibility) return;
        mesh.visibility = visibility;
        this.solidMaterial ??= mesh.material;
        const isFaded = visibility < 1;
        mesh.material = isFaded ? this.fadedMaterial : this.solidMaterial;
        mesh.alphaIndex = isFaded ? DRAWN_LAST : DEFAULT_ALPHA_INDEX;
    }

    /** カメラからアバターの体までの間にある建物 */
    private findHiding(): Set<Mesh> {
        const camera = this.scene.activeCamera;
        if (!camera) return new Set();
        const eye = camera.globalPosition;
        const body = bodyPoints(eye, this.playerPosition());
        // 形の端で薄くなったり戻ったりしないよう、一度隠したら、形を囲む箱から外れるまで続ける
        return new Set(this.models.parts
            .filter(({ mesh, items: [item] }) => {
                const shape = this.models.shapeOf(item);
                return shape && body.some((point) => hidesPoint(eye, point, item, shape, this.hiding.has(mesh)));
            })
            .map(({ mesh }) => mesh));
    }
}

/** アバターの頭・胸・左右の端。左右は、カメラから見た向き */
function bodyPoints(eye: Vector3, { x, y, z }: Vector3): Vector3[] {
    const [dx, dz] = [x - eye.x, z - eye.z];
    const distance = Math.hypot(dx, dz) || 1; // 真上から見ているときは 0
    const [sideX, sideZ] = [(dz / distance) * HALF_WIDTH, (-dx / distance) * HALF_WIDTH];
    return [
        new Vector3(x, y + HEAD_HEIGHT, z),
        new Vector3(x, y + BODY_HEIGHT, z),
        new Vector3(x + sideX, y + BODY_HEIGHT, z + sideZ),
        new Vector3(x - sideX, y + BODY_HEIGHT, z - sideZ),
    ];
}
