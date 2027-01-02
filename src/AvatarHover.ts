import { TransformNode, Vector3, type Scene } from "@babylonjs/core";
import { SELF_AVATAR_ID } from "./AvatarStand";
import { MouseOver, PICK_INTERVAL_MS } from "./MouseOver";
import { isTapOnBillboard, type Billboard } from "./TapTarget";
import { LABEL_BOTTOM, type LabelColor, type TreasureLabel } from "./TreasureLabel";

/** 名札の文字の中心から、札の下の端までの下がり (マス)。札で名札の文字を覆う */
const LABEL_DROP = 0.1;

/** アバターを表示する側 (SpriteAvatarSystem と NPCSystem) のうち、ここで使う部分 */
export interface HoverAvatars {
    readonly ids: Iterable<string>;
    bodyOf(id: string): Billboard | null;
    nameTagOf(id: string): { text: string; y: number } | null;
}

/** アバターにマウスを載せて止めるか、指で長押しすると、遠くでも読める大きさの札で名前を出す。自分は赤、ほかは青。札は 1 枚を使い回す */
export class AvatarHover {
    private readonly anchor: TransformNode;
    private readonly label: Pick<TreasureLabel, "show" | "hide" | "screenTop">;
    private readonly mouse: MouseOver;
    private nextPickAt = 0;
    /** マウスの下のアバター。名前は、しばらく止まってから出す */
    private hovered: { avatars: HoverAvatars; id: string } | null = null;
    private hasRested = false;
    private shownText = "";
    private shownColor: LabelColor | null = null;

    constructor(
        private readonly scene: Scene,
        private readonly sources: readonly HoverAvatars[],
        /** マウスの先で、向こうを隠す物までの距離。maxDistance までになければ Infinity */
        private readonly sightDistance: (maxDistance: number) => number,
        createLabel: (anchor: TransformNode) => Pick<TreasureLabel, "show" | "hide" | "screenTop">,
    ) {
        this.anchor = new TransformNode("avatarHoverAnchor", scene);
        this.label = createLabel(this.anchor);
        this.mouse = new MouseOver(scene, () => {
            this.hovered = null;
            this.hasRested = false;
            this.refreshLabel();
        });
        scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    /** マウスの下に、名前のあるアバターがいるか。止まるのを待っていて、まだ札を出していない間も含む */
    get isOverName(): boolean {
        return this.hovered !== null && !!this.hovered.avatars.nameTagOf(this.hovered.id)?.text;
    }

    /** マウスを載せて止めたアバターの ID */
    get hoveredId(): string | null {
        return this.hasRested ? this.hovered?.id ?? null : null;
    }

    /** 名前の札を出している */
    get isLabelShown(): boolean {
        return this.shownText !== "";
    }

    /** 出している札の上の端の、画面での高さ (CSS px)。出していなければ null */
    get labelTop(): number | null {
        return this.label.screenTop;
    }

    private update(now: number): void {
        if (now >= this.nextPickAt) {
            this.nextPickAt = now + PICK_INTERVAL_MS;
            this.hovered = this.mouse.isOver ? this.pick() : null;
            this.hasRested = this.mouse.restsOn(this.hovered?.id ?? null, now);
        }
        this.refreshLabel(); // 歩く相手に付いていくよう、毎フレーム
    }

    /** マウスかタップの先の、いちばん手前のアバター。まったく同じ所に重なっていれば、自分を選ぶ。物の裏に隠れていれば選ばない */
    pick(): { avatars: HoverAvatars; id: string } | null {
        const eye = this.scene.activeCamera?.globalPosition;
        if (!eye) return null;
        let nearest: { avatars: HoverAvatars; id: string } | null = null;
        let least = Infinity;
        for (const avatars of this.sources) {
            for (const id of avatars.ids) {
                const body = avatars.bodyOf(id);
                if (!body || !isTapOnBillboard(this.scene, body)) continue;
                const distance = Vector3.Distance(eye, body.center);
                if (distance > least || (distance === least && id !== SELF_AVATAR_ID)) continue;
                nearest = { avatars, id };
                least = distance;
            }
        }
        return nearest && this.sightDistance(least) < least ? null : nearest;
    }

    private refreshLabel(): void {
        const { avatars, id } = (this.hasRested ? this.hovered : null) ?? {};
        const body = id === undefined ? null : avatars?.bodyOf(id);
        const tag = id === undefined ? null : avatars?.nameTagOf(id);
        const text = body && tag ? tag.text : "";
        if (body && tag) this.anchor.position.set(body.center.x, tag.y - LABEL_DROP - LABEL_BOTTOM, body.center.z);
        const color = id === SELF_AVATAR_ID ? "red" : "blue";
        if (text === this.shownText && (!text || color === this.shownColor)) return;
        this.shownText = text;
        this.shownColor = color;
        if (text) this.label.show(text, color, true);
        else this.label.hide();
    }
}
