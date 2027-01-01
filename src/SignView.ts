import { TransformNode, type Nullable, type Observer, type Scene } from "@babylonjs/core";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";
import type { TreasureLabel } from "./TreasureLabel";

/** 看板の文を出す距離 (マス) */
const READ_DISTANCE = 3;

/** 立て看板。近づくと、いちばん近い看板の文を札で出す。札は全部の看板で 1 枚を使い回す */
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
        /** サーバーが決めた文の名前から、今の言語の文を返す */
        private readonly textOf: (name: string) => string,
        private readonly playerPosition: () => { x: number; z: number },
    ) {
        this.anchor = new TransformNode("signLabelAnchor", scene);
        this.label = createLabel(this.anchor);
    }

    set(items: readonly SceneryItem[]): void {
        this.board.set(items);
        this.items = items;
        this.read(null);
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = items.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.read(this.nearest())) : null;
    }

    private nearest(): SceneryItem | null {
        const { x, z } = this.playerPosition();
        let found: SceneryItem | null = null;
        let least = READ_DISTANCE;
        for (const item of this.items) {
            const distance = Math.hypot(item.x - x, item.z - z);
            if (distance > least) continue;
            found = item;
            least = distance;
        }
        return found;
    }

    private read(sign: SceneryItem | null): void {
        if (sign === this.reading) return;
        this.reading = sign;
        if (!sign?.text) {
            this.label.hide();
            return;
        }
        this.anchor.position.set(sign.x, 0, sign.z);
        this.label.show(this.textOf(sign.text), "green", false);
    }
}
