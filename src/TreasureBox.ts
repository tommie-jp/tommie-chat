import {
    AbstractMesh, Animation, Color3, CubicEase, EasingFunction, ImportMeshAsync, MeshBuilder, PBRMaterial, Scene,
    StandardMaterial, TransformNode,
} from "@babylonjs/core";
import { MouseOver, PICK_INTERVAL_MS } from "./MouseOver";
import type { TreasureBoxView, TreasureGain } from "./TreasureChest";
import { TreasureLabel, type LabelColor } from "./TreasureLabel";

/** 素材の入手元とライセンスは public/models/treasure/treasure_chest.LICENSE.txt */
export const MODEL_URL = "/models/treasure/treasure_chest.glb";
const LID_NAME = "chest_lid";
const COINS_NAME = "chest_coins";
/** 元のモデルは幅 1.7 マス */
const MODEL_SCALE = 0.5;
/** 画像の色に足す明るさ。影の側が暗く沈まないようにする */
const NORMAL_GLOW = new Color3(0.1, 0.1, 0.1);
/** 赤い箱の色。画像に掛ける色と、足す色 */
const RED_TINT = new Color3(1, 0.35, 0.35);
const RED_GLOW = new Color3(0.45, 0.02, 0.05);
const FALLBACK_SIZE = 0.8;

const LID_OPEN_ANGLE = -1.8;
const FPS = 60;
const LID_FRAMES = 36; // 0.6 秒
/** 札を出しておく時間 (ms)。ふたを開けたときは、金貨も同時に消す */
const LABEL_VISIBLE_MS = 3000;

/** 札の文。言語の切り替えに合わせるため、出すたびに呼ぶ */
interface TreasureTexts {
    /** 箱の名前 */
    name(): string;
    /** 自分が取ったとき。gold は増えた額 */
    found(gold: number): string;
    /** ほかの人が取ったとき。gold はその人が手に入れた額 */
    foundByOther(gold: number): string;
    /** 取ったばかりで、まだ取れないとき。sec は残りの秒 */
    rest(sec: number): string;
}

interface Message {
    text: string;
    color: LabelColor;
}

/** 宝箱。モデルは初めて表示するときに読み込み、読めなければ黄色い立方体で代える */
export class TreasureBox implements TreasureBoxView {
    private readonly root: TransformNode;
    private lid: AbstractMesh | null = null;
    /** モデルを読めないときは、金貨の代わりに黄色い立方体が入る */
    private coins: AbstractMesh | null = null;
    /** マウスを載せる対象 */
    private readonly parts = new Set<AbstractMesh>();
    private isLidOpen = false;
    private hasCoins = true;
    private isRed = false;
    /** モデルを読めないときの立方体は、色を変えないので null のまま */
    private material: StandardMaterial | null = null;
    private isLoadStarted = false;
    private readonly mouse: MouseOver;
    private nextPickAt = 0;
    /** マウスを載せて止めた */
    isHovered = false;
    private isNear = false;
    private isTapped = false;
    private tapTimer: ReturnType<typeof setTimeout> | undefined;
    /** 名前より優先して出す知らせ */
    private message: Message | null = null;
    private labelTimer: ReturnType<typeof setTimeout> | undefined;
    private label: TreasureLabel | null = null;

    constructor(
        private readonly scene: Scene,
        private readonly texts: TreasureTexts,
        /** マウスのない端末では、載せる代わりに、近づいたら名前を出す */
        private readonly showsNameWhenNear: boolean,
        /** マウスの先で、向こうを隠す物までの距離。maxDistance までになければ Infinity */
        private readonly sightDistance: (maxDistance: number) => number,
    ) {
        this.root = new TransformNode("treasureBox", scene);
        this.root.setEnabled(false);
        this.mouse = new MouseOver(scene, () => this.setHovered(false));
        scene.onBeforeRenderObservable.add(() => this.updateHover(performance.now()));
    }

    /** 出している札の上の端の、画面での高さ (CSS px)。出していなければ null */
    get labelTop(): number | null {
        return this.label?.screenTop ?? null;
    }

    /** isEmpty なら、ふたが開いた空の箱を出す。isRed なら赤い箱にする */
    show(x: number, z: number, isEmpty: boolean, isRed: boolean): void {
        this.resetLabel();
        this.isLidOpen = isEmpty;
        this.hasCoins = !isEmpty;
        this.isRed = isRed;
        this.applyState();
        this.root.position.set(x, 0, z);
        this.root.setEnabled(true);
        if (this.isLoadStarted) return;
        this.isLoadStarted = true;
        this.loadModel()
            .catch((e) => {
                console.warn("TreasureBox: 宝箱のモデルを読み込めないため、立方体で代えます:", e);
                this.createFallback();
            })
            .finally(() => this.applyState()); // 読み込みを待つ間に変わった状態を映す
    }

    hide(): void {
        this.resetLabel();
        this.root.setEnabled(false);
    }

    /** ふたを開けて金貨を見せ、しばらくしてから箱だけを残す。取った額も、自分とほかの人で色を変えた札で出す */
    open(gain: TreasureGain | null): void {
        this.setMessage(null);
        this.moveLid(true);
        if (gain) {
            this.setMessage(gain.isMine
                ? { text: this.texts.found(gain.amount), color: "blue" }
                : { text: this.texts.foundByOther(gain.amount), color: "green" });
        }
        this.labelTimer = setTimeout(() => {
            this.setMessage(null);
            this.setCoins(false);
        }, LABEL_VISIBLE_MS);
    }

    /** 自分がまた取れるまでの残り時間を、札でしばらく出す */
    showRest(restMs: number): void {
        this.setMessage({ text: this.texts.rest(Math.ceil(restMs / 1000)), color: "blue" });
        this.labelTimer = setTimeout(() => this.setMessage(null), LABEL_VISIBLE_MS);
    }

    /** プレイヤーが名前の読める距離に入った、または出た */
    setNear(isNear: boolean): void {
        this.isNear = isNear;
        this.refreshLabel();
    }

    /** タップされたので、名前をしばらく出す */
    showName(): void {
        clearTimeout(this.tapTimer);
        this.isTapped = true;
        this.refreshLabel();
        this.tapTimer = setTimeout(() => {
            this.isTapped = false;
            this.refreshLabel();
        }, LABEL_VISIBLE_MS);
    }

    private updateHover(now: number): void {
        if (now < this.nextPickAt) return;
        this.nextPickAt = now + PICK_INTERVAL_MS;
        const isUnderMouse = this.root.isEnabled() && this.mouse.isOver && this.isUnderMouse();
        this.setHovered(this.mouse.restsOn(isUnderMouse ? this.root : null, now));
    }

    private isUnderMouse(): boolean {
        // 箱は isPickable を切ってあるので (下の地面へ歩けるように)、自分で選んで調べる
        const pick = this.scene.pick(this.scene.pointerX, this.scene.pointerY, (mesh) => mesh.isEnabled() && this.parts.has(mesh));
        return pick.hit && this.sightDistance(pick.distance) >= pick.distance;
    }

    private setHovered(isHovered: boolean): void {
        if (isHovered === this.isHovered) return;
        this.isHovered = isHovered;
        this.refreshLabel();
    }

    /** 知らせを出す。null なら消して、出す条件がそろっていれば名前に戻す */
    private setMessage(message: Message | null): void {
        clearTimeout(this.labelTimer);
        this.message = message;
        this.refreshLabel();
    }

    private refreshLabel(): void {
        const isNameVisible = this.isHovered || this.isTapped || (this.showsNameWhenNear && this.isNear);
        const shown: Message | null = this.message ?? (isNameVisible ? { text: this.texts.name(), color: "blue" } : null);
        if (!shown) {
            this.label?.hide();
            return;
        }
        this.label ??= new TreasureLabel(this.scene, this.root);
        this.label.show(shown.text, shown.color, !this.message); // 名前は、景色の物と同じく、遠くでも読ませる
    }

    private resetLabel(): void {
        this.isHovered = false;
        this.isNear = false;
        clearTimeout(this.tapTimer);
        this.isTapped = false;
        this.setMessage(null);
    }

    /** 金貨を戻して、ふたを閉める */
    refill(): void {
        this.setMessage(null);
        this.setCoins(true);
        this.moveLid(false);
    }

    private setCoins(hasCoins: boolean): void {
        this.hasCoins = hasCoins;
        this.coins?.setEnabled(hasCoins);
    }

    private moveLid(isOpen: boolean): void {
        this.isLidOpen = isOpen;
        if (!this.lid) return;
        this.scene.stopAnimation(this.lid);
        const easing = new CubicEase();
        easing.setEasingMode(EasingFunction.EASINGMODE_EASEOUT);
        Animation.CreateAndStartAnimation(
            "treasureLid", this.lid, "rotation.x", FPS, LID_FRAMES,
            this.lid.rotation.x, isOpen ? LID_OPEN_ANGLE : 0, Animation.ANIMATIONLOOPMODE_CONSTANT, easing,
        );
    }

    /** 色とふたと金貨を、動きなしで今の状態に合わせる */
    private applyState(): void {
        if (this.material) {
            this.material.diffuseColor = this.isRed ? RED_TINT : Color3.White();
            this.material.emissiveColor = this.isRed ? RED_GLOW : NORMAL_GLOW;
        }
        this.coins?.setEnabled(this.hasCoins);
        if (!this.lid) return;
        this.scene.stopAnimation(this.lid);
        this.lid.rotation.x = this.isLidOpen ? LID_OPEN_ANGLE : 0;
    }

    private async loadModel(): Promise<void> {
        const { meshes } = await ImportMeshAsync(MODEL_URL, this.scene, {
            // 既定の sRGB 用の読み込みだと、StandardMaterial では画像が暗くなる
            pluginOptions: { gltf: { useSRGBBuffers: false } },
        });
        const lid = meshes.find((m) => m.name === LID_NAME);
        const coins = meshes.find((m) => m.name === COINS_NAME);
        if (!lid || !coins) {
            meshes[0]?.dispose(false, true);
            throw new Error(`${LID_NAME} か ${COINS_NAME} がありません`);
        }
        const pbr = lid.material as PBRMaterial;
        const material = this.createMaterial(pbr);
        this.material = material;
        const coinMaterial = this.createMaterial(pbr); // 箱を赤くしても、金貨は金色のまま
        for (const mesh of meshes) {
            if (mesh.material) {
                mesh.material = mesh === coins ? coinMaterial : material;
                this.parts.add(mesh);
            }
            mesh.isPickable = false; // 箱をクリックしても、下の地面へ歩けるようにする
        }
        pbr.dispose(); // 画像は material が使い続けるので残る
        meshes[0].parent = this.root;
        meshes[0].scaling.scaleInPlace(MODEL_SCALE);
        lid.rotationQuaternion = null; // rotation.x で開閉するため
        lid.rotation.setAll(0);
        this.lid = lid;
        this.coins = coins;
    }

    /** GLB の PBR 材質を、ほかの物と同じ軽い材質に替える */
    private createMaterial(pbr: PBRMaterial): StandardMaterial {
        const material = new StandardMaterial("treasureBoxMat", this.scene);
        material.diffuseTexture = pbr.albedoTexture;
        material.emissiveColor = NORMAL_GLOW;
        material.specularColor = Color3.Black();
        material.sideOrientation = pbr.sideOrientation;
        return material;
    }

    private createFallback(): void {
        const box = MeshBuilder.CreateBox("treasureBoxFallback", { size: FALLBACK_SIZE }, this.scene);
        box.position.y = FALLBACK_SIZE / 2;
        box.isPickable = false;
        const material = new StandardMaterial("treasureBoxMat", this.scene);
        material.diffuseColor = new Color3(1.0, 0.8, 0.1);
        material.emissiveColor = new Color3(0.4, 0.3, 0.0);
        box.material = material;
        box.parent = this.root;
        this.coins = box;
        this.parts.add(box);
    }
}
