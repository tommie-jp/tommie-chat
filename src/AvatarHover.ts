import { TransformNode, Vector3, type Scene } from "@babylonjs/core";
import { MouseOver } from "./MouseOver";
import { isTapOnBillboard, type Billboard } from "./TapTarget";
import { LABEL_BOTTOM, type TreasureLabel } from "./TreasureLabel";

/** マウスの下を調べる間隔 */
const PICK_INTERVAL_MS = 80;
/** 名札の文字の中心から、札の下の端までの下がり (マス)。札で名札の文字を覆う */
const LABEL_DROP = 0.1;

/** SpriteAvatarSystem のうち、ここで使う部分 */
interface Avatars {
    bodyOf(id: string): Billboard | null;
    nameTagOf(id: string): { text: string; y: number } | null;
}

/** ほかの人のアバターにマウスを載せると、遠くでも読める大きさの札で名前を出す。札は 1 枚を使い回す */
export class AvatarHover {
    private readonly anchor: TransformNode;
    private readonly label: Pick<TreasureLabel, "show" | "hide">;
    private readonly mouse: MouseOver;
    private nextPickAt = 0;
    private hoveredId: string | null = null;
    private shownText = "";

    constructor(
        private readonly scene: Scene,
        private readonly avatars: Avatars,
        /** 名前を出す相手 */
        private readonly targetIds: () => Iterable<string>,
        createLabel: (anchor: TransformNode) => Pick<TreasureLabel, "show" | "hide">,
    ) {
        this.anchor = new TransformNode("avatarHoverAnchor", scene);
        this.label = createLabel(this.anchor);
        this.mouse = new MouseOver(scene, () => {
            this.hoveredId = null;
            this.refreshLabel();
        });
        scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    /** 札を出しているか */
    get isShowing(): boolean {
        return this.shownText !== "";
    }

    private update(now: number): void {
        if (now >= this.nextPickAt) {
            this.nextPickAt = now + PICK_INTERVAL_MS;
            this.hoveredId = this.mouse.isOver ? this.pick() : null;
        }
        this.refreshLabel(); // 歩く相手に付いていくよう、毎フレーム
    }

    /** マウスの下の、いちばん手前の人 */
    private pick(): string | null {
        const eye = this.scene.activeCamera?.globalPosition;
        if (!eye) return null;
        let nearest: string | null = null;
        let least = Infinity;
        for (const id of this.targetIds()) {
            const body = this.avatars.bodyOf(id);
            if (!body || !isTapOnBillboard(this.scene, body)) continue;
            const distance = Vector3.Distance(eye, body.center);
            if (distance >= least) continue;
            nearest = id;
            least = distance;
        }
        return nearest;
    }

    private refreshLabel(): void {
        const body = this.hoveredId === null ? null : this.avatars.bodyOf(this.hoveredId);
        const tag = this.hoveredId === null ? null : this.avatars.nameTagOf(this.hoveredId);
        const text = body && tag ? tag.text : "";
        if (body && tag) this.anchor.position.set(body.center.x, tag.y - LABEL_DROP - LABEL_BOTTOM, body.center.z);
        if (text === this.shownText) return;
        this.shownText = text;
        if (text) this.label.show(text, "blue", true);
        else this.label.hide();
    }
}
