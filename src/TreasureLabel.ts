import { Color3, DynamicTexture, Mesh, MeshBuilder, Scene, StandardMaterial, TransformNode } from "@babylonjs/core";

const TEX_WIDTH = 480;
const TEX_HEIGHT = 72;
/** 画像の 1px のワールド単位。文字の高さは約 0.2 マスになる */
const PX_TO_WORLD = 1 / 150;
const FONT = "bold 30px sans-serif";
const PADDING_X = 28;
/** RPG のメッセージ窓。外側から順に、内側へ縮めながら重ねて塗る */
const FRAME_LAYERS = [
    { inset: 1, radius: 13, color: "#0a0f2c" },
    { inset: 4, radius: 10, color: "#ffffff" },
    { inset: 8, radius: 6, color: "#0a0f2c" },
];
const BODY = { inset: 10, radius: 4 };
/** 地の色 (上から下へ) */
const BODY_COLORS = {
    blue: { top: "#2f49a8", bottom: "#101a55" },
    green: { top: "#2f8a4a", bottom: "#0d4020" },
};
export type LabelColor = keyof typeof BODY_COLORS;
const TEXT_SHADOW_PX = 2;
/** 地面からの高さ。開いたふたの上 */
const LABEL_Y = 1.35;
/** アバターや名札の後ろに隠れないよう、ほかの物 (0) より後に描く */
const RENDERING_GROUP = 1;

type Fill = string | CanvasGradient;

/** 中央に置いた幅 width の角丸の四角を塗る。ctx.roundRect は iOS 16 より前にないため、arcTo で描く */
function fillRoundedRect(ctx: CanvasRenderingContext2D, width: number, inset: number, radius: number, fill: Fill): void {
    const left = (TEX_WIDTH - width) / 2 + inset;
    const right = (TEX_WIDTH + width) / 2 - inset;
    const bottom = TEX_HEIGHT - inset;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(left + radius, inset);
    ctx.arcTo(right, inset, right, bottom, radius);
    ctx.arcTo(right, bottom, left, bottom, radius);
    ctx.arcTo(left, bottom, left, inset, radius);
    ctx.arcTo(left, inset, right, inset, radius);
    ctx.closePath();
    ctx.fill();
}

/** 宝箱の上に出す、RPG のメッセージ窓のような小さな札。画面の操作は妨げない */
export class TreasureLabel {
    private readonly plane: Mesh;
    private readonly texture: DynamicTexture;

    constructor(scene: Scene, parent: TransformNode) {
        this.texture = new DynamicTexture("treasureLabelTex", { width: TEX_WIDTH, height: TEX_HEIGHT }, scene, true);
        this.texture.hasAlpha = true;
        const material = new StandardMaterial("treasureLabelMat", scene);
        material.diffuseTexture = this.texture;
        material.useAlphaFromDiffuseTexture = true;
        material.emissiveColor = Color3.White();
        material.disableLighting = true;
        material.fogEnabled = false;

        this.plane = MeshBuilder.CreatePlane(
            "treasureLabel", { width: TEX_WIDTH * PX_TO_WORLD, height: TEX_HEIGHT * PX_TO_WORLD }, scene,
        );
        this.plane.material = material;
        this.plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
        this.plane.renderingGroupId = RENDERING_GROUP;
        this.plane.isPickable = false;
        this.plane.parent = parent;
        this.plane.position.y = LABEL_Y;
        this.plane.setEnabled(false);
    }

    show(text: string, color: LabelColor): void {
        this.draw(text, color);
        this.plane.setEnabled(true);
    }

    hide(): void {
        this.plane.setEnabled(false);
    }

    private draw(text: string, color: LabelColor): void {
        const ctx = this.texture.getContext() as unknown as CanvasRenderingContext2D;
        ctx.clearRect(0, 0, TEX_WIDTH, TEX_HEIGHT);
        ctx.font = FONT;
        const width = Math.min(TEX_WIDTH, ctx.measureText(text).width + PADDING_X * 2);
        for (const layer of FRAME_LAYERS) fillRoundedRect(ctx, width, layer.inset, layer.radius, layer.color);
        const body = ctx.createLinearGradient(0, BODY.inset, 0, TEX_HEIGHT - BODY.inset);
        body.addColorStop(0, BODY_COLORS[color].top);
        body.addColorStop(1, BODY_COLORS[color].bottom);
        fillRoundedRect(ctx, width, BODY.inset, BODY.radius, body);

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const maxTextWidth = TEX_WIDTH - PADDING_X * 2;
        ctx.fillStyle = "#000000";
        ctx.fillText(text, TEX_WIDTH / 2 + TEXT_SHADOW_PX, TEX_HEIGHT / 2 + TEXT_SHADOW_PX, maxTextWidth);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, TEX_WIDTH / 2, TEX_HEIGHT / 2, maxTextWidth);
        this.texture.update();
    }
}
