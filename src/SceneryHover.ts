import { TransformNode, type Ray, type Scene } from "@babylonjs/core";
import { MouseOver, PICK_INTERVAL_MS } from "./MouseOver";
import type { SceneryHit } from "./SceneryPick";
import type { SceneryItem } from "./ScenerySystem";
import { LABEL_BOTTOM, type TreasureLabel } from "./TreasureLabel";

/** 物の上の端と札の間 */
const LABEL_GAP = 0.15;
/** 高い木でも札が画面の上に切れないよう、札の下の端はこれより高くしない */
const MAX_LABEL_HEIGHT = 2.5;

/** 景色の物にマウスを載せて止めるか、指で長押しすると、その名前を札で出す。札は 1 枚を使い回す */
export class SceneryHover {
    private readonly anchor: TransformNode;
    private readonly label: Pick<TreasureLabel, "show" | "hide" | "screenTop">;
    private readonly mouse: MouseOver;
    private nextPickAt = 0;
    private shown: SceneryItem | null = null;
    private hovered: SceneryItem | null = null;

    constructor(
        private readonly scene: Scene,
        private readonly scenery: { pick(ray: Ray): SceneryHit | null },
        createLabel: (anchor: TransformNode) => Pick<TreasureLabel, "show" | "hide" | "screenTop">,
        private readonly nameOf: (item: SceneryItem) => string,
    ) {
        this.anchor = new TransformNode("sceneryHoverAnchor", scene);
        this.label = createLabel(this.anchor);
        this.mouse = new MouseOver(scene, () => {
            this.hovered = null;
            this.show(null);
        });
        // マウスを止めたまま歩いても合うよう、動いたときだけでなく、決まった間隔で調べる
        scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    /** マウスを載せて止めた物。札を出さない、掲示板や読んでいる看板も含む */
    get hoveredItem(): SceneryItem | null {
        return this.hovered;
    }

    /** 名前の札を出している */
    get isLabelShown(): boolean {
        return this.shown !== null;
    }

    /** 出している札の上の端の、画面での高さ (CSS px)。出していなければ null */
    get labelTop(): number | null {
        return this.label.screenTop;
    }

    private update(now: number): void {
        if (now < this.nextPickAt) return;
        this.nextPickAt = now + PICK_INTERVAL_MS;
        const under = this.mouse.isOver ? this.pick() : null;
        const hit = this.mouse.restsOn(under?.item ?? null, now) ? under : null;
        this.hovered = hit?.item ?? null;
        this.show(hit?.isLabeled ? null : hit); // 近づいて文を出している看板などには、札を重ねない
    }

    private pick(): SceneryHit | null {
        const { scene } = this;
        return this.scenery.pick(scene.createPickingRay(scene.pointerX, scene.pointerY, null, scene.activeCamera));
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
