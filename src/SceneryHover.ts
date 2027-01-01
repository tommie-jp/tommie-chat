import { PointerEventTypes, TransformNode, type Ray, type Scene } from "@babylonjs/core";
import type { SceneryHit } from "./SceneryPick";
import type { SceneryItem } from "./ScenerySystem";
import type { TreasureLabel } from "./TreasureLabel";

/** マウスの下を調べる間隔 */
const PICK_INTERVAL_MS = 80;
/** 札の下の端は、札を付けた点からこれだけ上にある (マス) */
const LABEL_BOTTOM = 1.1;
/** 物の上の端と札の間 */
const LABEL_GAP = 0.15;
/** 高い木でも札が画面の上に切れないよう、札の下の端はこれより高くしない */
const MAX_LABEL_HEIGHT = 2.5;

/** 景色の物にマウスを載せると、その名前を札で出す。札は 1 枚を使い回す */
export class SceneryHover {
    private readonly anchor: TransformNode;
    private readonly label: Pick<TreasureLabel, "show" | "hide">;
    private isMouseOver = false;
    private nextPickAt = 0;
    private shown: SceneryItem | null = null;

    constructor(
        private readonly scene: Scene,
        private readonly scenery: { pick(ray: Ray): SceneryHit | null },
        createLabel: (anchor: TransformNode) => Pick<TreasureLabel, "show" | "hide">,
        private readonly nameOf: (item: SceneryItem) => string,
    ) {
        this.anchor = new TransformNode("sceneryHoverAnchor", scene);
        this.label = createLabel(this.anchor);
        scene.onPointerObservable.add((info) => {
            this.isMouseOver = (info.event as PointerEvent).pointerType === "mouse";
        }, PointerEventTypes.POINTERMOVE);
        // マウスが画面の外やパネルの上へ出たとき
        scene.getEngine().onCanvasPointerOutObservable.add(() => {
            this.isMouseOver = false;
            this.show(null);
        });
        // マウスを止めたまま歩いても合うよう、動いたときだけでなく、決まった間隔で調べる
        scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    private update(now: number): void {
        if (now < this.nextPickAt) return;
        this.nextPickAt = now + PICK_INTERVAL_MS;
        this.show(this.isMouseOver ? this.pick() : null);
    }

    private pick(): SceneryHit | null {
        const { scene } = this;
        const hit = this.scenery.pick(scene.createPickingRay(scene.pointerX, scene.pointerY, null, scene.activeCamera));
        return hit?.isLabeled ? null : hit; // 近づいて文を出している看板などには、札を重ねない
    }

    private show(hit: SceneryHit | null): void {
        const item = hit?.item ?? null;
        if (item === this.shown) return;
        this.shown = item;
        if (!hit) {
            this.label.hide();
            return;
        }
        this.anchor.position.set(hit.item.x, Math.min(hit.height + LABEL_GAP, MAX_LABEL_HEIGHT) - LABEL_BOTTOM, hit.item.z);
        this.label.show(this.nameOf(hit.item), "blue", true);
    }
}
