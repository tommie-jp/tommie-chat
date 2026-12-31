import {
    AbstractMesh, Animation, Color3, CubicEase, EasingFunction, ImportMeshAsync, MeshBuilder, PBRMaterial, Scene, StandardMaterial, TransformNode,
} from "@babylonjs/core";
import { TreasureLabel } from "./TreasureLabel";

/** 素材の入手元とライセンスは public/models/treasure/treasure_chest.LICENSE.txt */
const MODEL_URL = "/models/treasure/treasure_chest.glb";
const LID_NAME = "chest_lid";
const COINS_NAME = "chest_coins";
/** 元のモデルは幅 1.7 マス */
const MODEL_SCALE = 0.5;
/** 画像の色に足す明るさ。影の側が暗く沈まないようにする */
const GLOW = 0.1;
const FALLBACK_SIZE = 0.8;

const LID_OPEN_ANGLE = -1.8;
const FPS = 60;
const LID_FRAMES = 36; // 0.6 秒
/** 札を出しておく時間 (ms)。ふたを開けたときは、金貨も同時に消す */
const LABEL_VISIBLE_MS = 3000;

/** 札の文。言語の切り替えに合わせるため、出すたびに呼ぶ */
interface TreasureTexts {
    /** 自分が取ったとき */
    found(): string;
    /** 取ったばかりで、まだ取れないとき。sec は残りの秒 */
    rest(sec: number): string;
}

/** 宝箱。モデルは初めて表示するときに読み込み、読めなければ黄色い立方体で代える */
export class TreasureBox {
    private readonly root: TransformNode;
    private lid: AbstractMesh | null = null;
    /** モデルを読めないときは、金貨の代わりに黄色い立方体が入る */
    private coins: AbstractMesh | null = null;
    private isLidOpen = false;
    private hasCoins = true;
    private isLoadStarted = false;
    private labelTimer: ReturnType<typeof setTimeout> | undefined;
    private label: TreasureLabel | null = null;

    constructor(
        private readonly scene: Scene,
        private readonly texts: TreasureTexts,
    ) {
        this.root = new TransformNode("treasureBox", scene);
        this.root.setEnabled(false);
    }

    /** isEmpty なら、ふたが開いた空の箱を出す */
    show(x: number, z: number, isEmpty: boolean): void {
        this.hideLabel();
        this.isLidOpen = isEmpty;
        this.hasCoins = !isEmpty;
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
        this.hideLabel();
        this.root.setEnabled(false);
    }

    /** ふたを開けて金貨を見せ、しばらくしてから箱だけを残す。自分が取ったときは札も出す */
    open(isMine: boolean): void {
        this.hideLabel();
        this.moveLid(true);
        if (isMine) this.showLabel(this.texts.found());
        this.labelTimer = setTimeout(() => {
            this.hideLabel();
            this.setCoins(false);
        }, LABEL_VISIBLE_MS);
    }

    /** 自分がまた取れるまでの残り時間を、札でしばらく出す */
    showRest(restMs: number): void {
        this.hideLabel();
        this.showLabel(this.texts.rest(Math.ceil(restMs / 1000)));
        this.labelTimer = setTimeout(() => this.hideLabel(), LABEL_VISIBLE_MS);
    }

    private showLabel(text: string): void {
        this.label ??= new TreasureLabel(this.scene, this.root);
        this.label.show(text);
    }

    /** 金貨を戻して、ふたを閉める */
    refill(): void {
        this.hideLabel();
        this.setCoins(true);
        this.moveLid(false);
    }

    private hideLabel(): void {
        clearTimeout(this.labelTimer);
        this.label?.hide();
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

    /** ふたと金貨を、動きなしで今の状態に合わせる */
    private applyState(): void {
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
        for (const mesh of meshes) {
            if (mesh.material) mesh.material = material;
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
        material.emissiveColor = new Color3(GLOW, GLOW, GLOW);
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
    }
}
