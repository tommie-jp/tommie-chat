import {
    Animation, Color3, CubicEase, EasingFunction, ImportMeshAsync, MeshBuilder, PBRMaterial, Scene, StandardMaterial, TransformNode,
} from "@babylonjs/core";

/** 素材の入手元とライセンスは public/models/treasure/chest_gold.LICENSE.txt */
const MODEL_URL = "/models/treasure/chest_gold.glb";
const LID_NAME = "chest_gold_lid";
/** 元のモデルは幅 1.7 マス */
const MODEL_SCALE = 0.5;
/** 画像の色に足す明るさ。影の側が暗く沈まないようにする */
const GLOW = 0.1;
const FALLBACK_SIZE = 0.8;

const LID_OPEN_ANGLE = -1.8;
const FPS = 60;
const LID_OPEN_FRAMES = 36; // 0.6 秒
/** ふたを開けてから箱を消すまでの時間 (ms)。「見つけた」の表示時間と同じ */
const HIDE_AFTER_OPEN_MS = 3000;

/** 宝箱。モデルは初めて表示するときに読み込み、読めなければ黄色い立方体で代える */
export class TreasureBox {
    private readonly root: TransformNode;
    private lid: TransformNode | null = null;
    private isLoadStarted = false;
    private hideTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly scene: Scene) {
        this.root = new TransformNode("treasureBox", scene);
        this.root.setEnabled(false);
    }

    show(x: number, z: number): void {
        this.close();
        this.root.position.set(x, 0, z);
        this.root.setEnabled(true);
        if (this.isLoadStarted) return;
        this.isLoadStarted = true;
        this.loadModel().catch((e) => {
            console.warn("TreasureBox: 宝箱のモデルを読み込めないため、立方体で代えます:", e);
            this.createFallback();
        });
    }

    hide(): void {
        this.close();
        this.root.setEnabled(false);
    }

    /** ふたを開け、しばらく見せてから消す */
    open(): void {
        this.close();
        this.hideTimer = setTimeout(() => this.hide(), HIDE_AFTER_OPEN_MS);
        if (!this.lid) return;
        const easing = new CubicEase();
        easing.setEasingMode(EasingFunction.EASINGMODE_EASEOUT);
        Animation.CreateAndStartAnimation(
            "treasureLidOpen", this.lid, "rotation.x", FPS, LID_OPEN_FRAMES,
            0, LID_OPEN_ANGLE, Animation.ANIMATIONLOOPMODE_CONSTANT, easing,
        );
    }

    private close(): void {
        clearTimeout(this.hideTimer);
        if (!this.lid) return;
        this.scene.stopAnimation(this.lid);
        this.lid.rotation.x = 0;
    }

    private async loadModel(): Promise<void> {
        const { meshes } = await ImportMeshAsync(MODEL_URL, this.scene, {
            // 既定の sRGB 用の読み込みだと、StandardMaterial では画像が暗くなる
            pluginOptions: { gltf: { useSRGBBuffers: false } },
        });
        const lid = meshes.find((m) => m.name === LID_NAME);
        if (!lid) {
            meshes[0]?.dispose(false, true);
            throw new Error(`${LID_NAME} がありません`);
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
    }
}
