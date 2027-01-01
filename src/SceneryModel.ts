import {
    Color3, ImportMeshAsync, Matrix, Mesh, PBRMaterial, Quaternion, StandardMaterial, Vector3, VertexBuffer, type AbstractMesh, type Ray, type Scene,
} from "@babylonjs/core";
import { createPickShape, pickItem, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** 1 個ずつ色を変える部品の、GLB の中での材質名 */
const TINT_MATERIAL = "tint";
/** 影の側が暗く沈まないように足す明るさ */
const GLOW = new Color3(0.05, 0.05, 0.05);
const UP = Vector3.Up();

/** 1 種類の飾り。GLB を 1 回だけ読み、いくつ置いても部品の数だけの描画で済ませる (thin instance) */
export class SceneryModel implements SceneryModelView {
    private parts: Mesh[] = [];
    private shape: PickShape | undefined;
    private loading: Promise<void> | null = null;
    private items: readonly SceneryItem[] = [];

    constructor(
        private readonly scene: Scene,
        /** 素材の入手元とライセンスは、同じ場所の .LICENSE.txt */
        private readonly url: string,
    ) {}

    /** 今ある物をすべて置き換える。GLB は、初めて置くときに読み込む */
    async set(items: readonly SceneryItem[]): Promise<void> {
        this.items = items;
        if (items.length > 0) {
            this.loading ??= this.loadParts();
            try {
                await this.loading;
            } catch (e) {
                console.warn(`SceneryModel: ${this.url} を読み込めないため、出しません:`, e);
                this.loading = null; // 次に置くときにやり直す
                return;
            }
        }
        this.place(); // 読み込みを待つ間に変わっていたら、新しいほうを置く
    }

    pick(ray: Ray): SceneryHit | null {
        return pickItem(ray, this.items, () => this.shape);
    }

    private place(): void {
        const matrices = new Float32Array(this.items.length * 16);
        const colors = new Float32Array(this.items.length * 4);
        this.items.forEach((item, i) => {
            Matrix.Compose(
                new Vector3(item.scale, item.scale, item.scale), Quaternion.RotationAxis(UP, item.rot), new Vector3(item.x, 0, item.z),
            ).copyToArray(matrices, i * 16);
            const { r, g, b } = Color3.FromHexString(item.color);
            colors.set([r, g, b, 1], i * 4);
        });
        for (const part of this.parts) {
            part.setEnabled(this.items.length > 0);
            if (this.items.length === 0) continue;
            part.thinInstanceSetBuffer("matrix", matrices, 16);
            if (part.material?.name === TINT_MATERIAL) part.thinInstanceSetBuffer("color", colors, 4);
            part.thinInstanceRefreshBoundingInfo(true);
        }
    }

    private async loadParts(): Promise<void> {
        const { meshes } = await ImportMeshAsync(this.url, this.scene, {
            pluginOptions: { gltf: { useSRGBBuffers: false } }, // 付けないと、StandardMaterial では画像が暗くなる
        });
        const parts = meshes.filter((mesh): mesh is Mesh => mesh instanceof Mesh && mesh.getTotalVertices() > 0);
        for (const part of parts) this.preparePart(part);
        for (const mesh of meshes as AbstractMesh[]) if (!parts.includes(mesh as Mesh)) mesh.dispose();
        this.parts = parts;
        this.shape = createPickShape(parts.map((part) => ({
            positions: part.getVerticesData(VertexBuffer.PositionKind) ?? [], indices: part.getIndices() ?? [],
        })));
    }

    private preparePart(part: Mesh): void {
        // 向きや左右の反転を形に焼き込み、置く位置をそのまま指定できるようにする
        const world = part.computeWorldMatrix(true).clone();
        part.parent = null;
        part.position.setAll(0);
        part.rotationQuaternion = null;
        part.rotation.setAll(0);
        part.scaling.setAll(1);
        part.bakeTransformIntoVertices(world);
        part.computeWorldMatrix(true);

        const pbr = part.material as PBRMaterial;
        const material = new StandardMaterial(pbr.name, this.scene);
        material.diffuseColor = pbr.albedoColor.clone(); // GLB の色は画面の色で書いてある
        material.diffuseTexture = pbr.albedoTexture; // 画像のないモデルでは null
        material.emissiveColor = GLOW;
        material.specularColor = Color3.Black();
        part.material = material;
        pbr.dispose();

        part.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        part.thinInstanceEnablePicking = false;
        part.setEnabled(false);
    }
}
