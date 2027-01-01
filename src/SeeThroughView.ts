import { Vector3, type Material, type Mesh, type Nullable, type Observer, type Ray, type Scene } from "@babylonjs/core";
import { hidesPoint, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** アバターを隠す物の濃さ (1 で元のまま)。アバターがはっきり見え、物の形も分かる濃さ */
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

/** 中の 1 個だけを薄くできる飾り */
export interface SeeThroughModels extends SceneryModelView {
    /** 今出している物。置き直すと、別の配列になる */
    readonly parts: readonly { readonly items: readonly SceneryItem[] }[];
    /** item の、倍率 1 のときの形 */
    shapeOf(item: SceneryItem): PickShape | undefined;
    /** item だけを描くメッシュを返す。まとめて描いていたら、putBack するまで抜き出す */
    takeOut(item: SceneryItem): readonly Mesh[];
    putBack(item: SceneryItem): void;
}

/** アバターを隠せる大きさの物 */
interface Blocker {
    item: SceneryItem;
    shape: PickShape;
    /** 置いた点から、いちばん遠い角までの水平の距離 (マス) */
    radius: number;
}

/** 薄くしている途中のメッシュと、その材質 */
interface FadingMesh {
    mesh: Mesh;
    solid: Material;
    faded: Material;
}

/** カメラと自分のアバターの間に入った物を、薄くして透かす飾り。薄くする物だけを、まとめたメッシュから抜き出す */
export class SeeThroughView implements SceneryModelView {
    /** 元の材質ごとの、薄くするときの材質 */
    private readonly fadedMaterials = new Map<Material, Material>();
    private observer: Nullable<Observer<Scene>> = null;
    /** blockers を作ったときの、models の中身。置き直されると別の配列になる */
    private parts: SeeThroughModels["parts"] = [];
    private blockers: readonly Blocker[] = [];
    private hiding: ReadonlySet<SceneryItem> = new Set();
    /** 抜き出してある物。元の濃さに戻りきるまで残す */
    private readonly fading = new Map<SceneryItem, readonly FadingMesh[]>();
    private untilCheck = 0;

    constructor(
        private readonly scene: Scene,
        private readonly models: SeeThroughModels,
        private readonly playerPosition: () => Vector3,
        /** 頭・胸・左右の端の 4 か所のうち、いくつ隠れたら薄くするか。細い幹のように、体がほぼ見える物で薄くしないときは増やす */
        private readonly hiddenPoints = 1,
    ) {}

    async set(items: readonly SceneryItem[]): Promise<void> {
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = items.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.update(this.scene.getEngine().getDeltaTime())) : null;
        this.untilCheck = 0;
        await this.models.set(items);
    }

    pick(ray: Ray): SceneryHit | null {
        const hit = this.models.pick?.(ray) ?? null;
        return hit && { ...hit, isFaded: this.hiding.has(hit.item) };
    }

    private update(deltaMs: number): void {
        if (this.parts !== this.models.parts) this.reset();
        this.untilCheck -= deltaMs;
        if (this.untilCheck <= 0) {
            this.untilCheck = CHECK_INTERVAL_MS;
            this.hiding = this.findHiding();
            for (const item of this.hiding) {
                if (!this.fading.has(item)) this.fading.set(item, this.models.takeOut(item).map((mesh) => this.prepare(mesh)));
            }
        }
        const step = (1 - FADED_VISIBILITY) * deltaMs / FADE_MS;
        for (const [item, meshes] of this.fading) {
            const isHiding = this.hiding.has(item);
            for (const mesh of meshes) fade(mesh, isHiding ? -step : step);
            if (isHiding || meshes.some(({ mesh }) => mesh.visibility < 1)) continue;
            this.fading.delete(item);
            this.models.putBack(item);
        }
    }

    /** models が置き直された。抜き出したメッシュは、models が片付けてある */
    private reset(): void {
        this.parts = this.models.parts;
        this.fading.clear();
        this.hiding = new Set();
        this.blockers = this.parts.flatMap(({ items }) => items).flatMap((item) => {
            const shape = this.models.shapeOf(item);
            if (!shape || shape.max.y * item.scale < HEAD_HEIGHT) return []; // 頭より低い物は、アバターを隠しきれない
            const { min, max } = shape;
            const radius = Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z)) * item.scale;
            return [{ item, shape, radius }];
        });
    }

    /** 薄くするときの材質を用意する。同じ材質の物では使い回す */
    private prepare(mesh: Mesh): FadingMesh {
        const solid = mesh.material!; // 飾りには、必ず材質がある
        const faded = this.fadedMaterials.get(solid) ?? solid.clone(`${solid.name}Faded`)!;
        faded.needDepthPrePass = true; // いちばん手前の面だけを描く。ないと、裏の壁や屋根が重なって見える
        this.fadedMaterials.set(solid, faded);
        return { mesh, solid, faded };
    }

    /** カメラからアバターの体までの間にある物 */
    private findHiding(): Set<SceneryItem> {
        const camera = this.scene.activeCamera;
        if (!camera) return new Set();
        const eye = camera.globalPosition;
        const player = this.playerPosition();
        const body = bodyPoints(eye, player);
        const near = this.blockers.filter(({ item, radius }) => distanceToLine(item, eye, player) <= radius + HALF_WIDTH); // 大半の物は、ここで外れる
        // 形の端で薄くなったり戻ったりしないよう、一度隠したら、形を囲む箱から外れるまで続ける
        const hidersByPoint = body.map((point) => near.filter(({ item, shape }) => hidesPoint(eye, point, item, shape, this.hiding.has(item))));
        // 何本かの木が分けて隠すこともあるので、隠れた所は、全部の物を合わせて数える
        if (hidersByPoint.filter((hiders) => hiders.length > 0).length < this.hiddenPoints) return new Set();
        return new Set(hidersByPoint.flat().map(({ item }) => item));
    }
}

function fade({ mesh, solid, faded }: FadingMesh, step: number): void {
    const visibility = Math.min(1, Math.max(FADED_VISIBILITY, mesh.visibility + step));
    if (visibility === mesh.visibility) return;
    mesh.visibility = visibility;
    const isFaded = visibility < 1;
    mesh.material = isFaded ? faded : solid;
    mesh.alphaIndex = isFaded ? DRAWN_LAST : DEFAULT_ALPHA_INDEX;
}

/** 上から見た、点 p から線分 a-b までの距離 */
function distanceToLine(p: { x: number; z: number }, a: Vector3, b: Vector3): number {
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const lengthSquared = dx * dx + dz * dz;
    const along = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lengthSquared));
    return Math.hypot(p.x - a.x - dx * along, p.z - a.z - dz * along);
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
