import { TransformNode, type Nullable, type Observer, type Ray, type Scene } from "@babylonjs/core";
import type { SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";
import type { TreasureLabel } from "./TreasureLabel";

/** 立て看板や見本市の物など、text のある物に近づくと、札で文を出す。種類をまたいで、いちばん近い 1 つの文だけを出し、札は 1 枚を使い回す */
export class SignView implements SceneryModelView {
    private readonly anchor: TransformNode;
    private readonly label: Pick<TreasureLabel, "show" | "hide">;
    private items: readonly SceneryItem[] = [];
    private reading: SceneryItem | null = null;
    private observer: Nullable<Observer<Scene>> = null;

    constructor(
        private readonly scene: Scene,
        private readonly board: SceneryModelView,
        createLabel: (anchor: TransformNode) => Pick<TreasureLabel, "show" | "hide">,
        /** 札に出す文を、今の言語で返す */
        private readonly textOf: (item: SceneryItem) => string,
        private readonly playerPosition: () => { x: number; z: number },
        /** 文を出す距離 (マス) */
        private readonly readDistanceOf: (item: SceneryItem) => number,
    ) {
        this.anchor = new TransformNode("signLabelAnchor", scene);
        this.label = createLabel(this.anchor);
    }

    set(items: readonly SceneryItem[]): void {
        this.board.set(items);
        this.items = items.filter((item) => item.text);
        this.read(null);
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = this.items.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.read(this.nearest())) : null;
    }

    pick(ray: Ray): SceneryHit | null {
        const hit = this.board.pick?.(ray) ?? null;
        return hit && { ...hit, isLabeled: hit.isLabeled || hit.item === this.reading };
    }

    private nearest(): SceneryItem | null {
        const { x, z } = this.playerPosition();
        let found: SceneryItem | null = null;
        let least = Infinity;
        for (const item of this.items) {
            const distance = Math.hypot(item.x - x, item.z - z);
            if (distance > least || distance > this.readDistanceOf(item)) continue;
            found = item;
            least = distance;
        }
        return found;
    }

    private read(sign: SceneryItem | null): void {
        if (sign === this.reading) return;
        this.reading = sign;
        if (!sign) {
            this.label.hide();
            return;
        }
        this.anchor.position.set(sign.x, 0, sign.z);
        this.label.show(this.textOf(sign), "green", false);
    }
}
