import type { Nullable, Observer, Ray, Scene } from "@babylonjs/core";
import { CampfireFlame, type FlameSpot } from "./CampfireFlame";
import type { SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** items.glb の中の、たいまつの名前 */
const TORCH_MODEL = "torch";
/** 火皿の底の位置 (倍率 1 のときのマス)。柄が傾いているので、置いた点から少し横へずれる */
const CUP = { x: -0.027, y: 0.512 };
/** たいまつの倍率に対する、炎の倍率 (焚き火の炎を 1 とする) */
const FLAME_SCALE = 1.6;
/** 倍率 1 の炎の高さ (マス) */
const FLAME_HEIGHT = 0.5;
const FLAME_COLOR = "#ff7a2a";

const isTorch = (item: SceneryItem): boolean => item.model === TORCH_MODEL;

/** たいまつの火皿の位置。向き (rot) の回り方は、NatureKitView のモデルとそろえる */
const flameOf = ({ x, z, rot, scale }: SceneryItem): FlameSpot => ({
    x: x + CUP.x * Math.cos(rot) * scale,
    y: CUP.y * scale,
    z: z - CUP.x * Math.sin(rot) * scale,
    scale: scale * FLAME_SCALE,
    color: FLAME_COLOR,
});

/** RPG のアイテム。モデルの表示は models に任せ、たいまつにだけ、ゆれる炎を足す */
export class TorchView implements SceneryModelView {
    private readonly flame: CampfireFlame;
    private observer: Nullable<Observer<Scene>> = null;

    constructor(private readonly scene: Scene, private readonly models: SceneryModelView) {
        this.flame = new CampfireFlame(scene);
    }

    set(items: readonly SceneryItem[]): void {
        this.models.set(items);
        const flames = items.filter(isTorch).map(flameOf);
        this.flame.set(flames);
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = flames.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.flame.sway(performance.now() / 1000)) : null;
    }

    /** たいまつの札は、炎に重ならない高さに出す */
    pick(ray: Ray): SceneryHit | null {
        const hit = this.models.pick?.(ray) ?? null;
        if (!hit || !isTorch(hit.item)) return hit;
        return { ...hit, height: (CUP.y + FLAME_HEIGHT * FLAME_SCALE) * hit.item.scale };
    }
}
