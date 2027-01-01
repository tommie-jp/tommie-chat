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
/** この大きさ (マス) の区画ごとに分けて描く。画面に入らない区画は描かれない。区画の中心は原点にそろえ、開始地点のまわりが 1 区画に収まるようにする */
const REGION_SIZE = 100;

/** 1 種類の飾り。GLB を 1 回だけ読み、近くの物は、いくつ置いても部品の数だけの描画で済ませる (thin instance) */
export class SceneryModel implements SceneryModelView {
    /** GLB の部品。複製の元にするだけで、これ自体は描かない */
    private parts: Mesh[] = [];
    private meshes: Mesh[] = [];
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
        for (const mesh of this.meshes) mesh.dispose();
        this.meshes = groupByRegion(this.items).flatMap((items) => this.createRegion(items));
    }

    private createRegion(items: readonly SceneryItem[]): Mesh[] {
        const matrices = new Float32Array(items.length * 16);
        const colors = new Float32Array(items.length * 4);
        items.forEach((item, i) => {
            Matrix.Compose(
                new Vector3(item.scale, item.scale, item.scale), Quaternion.RotationAxis(UP, item.rot), new Vector3(item.x, 0, item.z),
            ).copyToArray(matrices, i * 16);
            const { r, g, b } = Color3.FromHexString(item.color);
            colors.set([r, g, b, 1], i * 4);
        });
        return this.parts.map((part) => {
            const mesh = part.clone(part.name);
            mesh.makeGeometryUnique(); // 置き場所は形と一緒に持たれるので、区画どうしで形を共有できない
            mesh.thinInstanceSetBuffer("matrix", matrices, 16);
            if (mesh.material?.name === TINT_MATERIAL) mesh.thinInstanceSetBuffer("color", colors, 4);
            mesh.thinInstanceRefreshBoundingInfo(true);
            mesh.setEnabled(true);
            return mesh;
        });
    }

    private async loadParts(): Promise<void> {
        const { meshes } = await ImportMeshAsync(this.url, this.scene, {
            pluginOptions: { gltf: { useSRGBBuffers: false } }, // 付けないと、StandardMaterial では画像が暗くなる
        });
        const parts = meshes.filter((mesh): mesh is Mesh => mesh instanceof Mesh && mesh.getTotalVertices() > 0);
        // 部品どうしで 1 つの材質を共有するモデルもあるので、材質は先にまとめて替える
        const materials = new Map([...new Set(parts.map((part) => part.material as PBRMaterial))].map((pbr) => [pbr, this.createMaterial(pbr)]));
        for (const part of parts) {
            part.material = materials.get(part.material as PBRMaterial)!;
            this.preparePart(part);
        }
        for (const pbr of materials.keys()) pbr.dispose();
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

        part.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        part.thinInstanceEnablePicking = false;
        part.setEnabled(false);
    }

    private createMaterial(pbr: PBRMaterial): StandardMaterial {
        const material = new StandardMaterial(pbr.name, this.scene);
        material.diffuseColor = pbr.albedoColor.clone(); // GLB の色は画面の色で書いてある
        material.diffuseTexture = pbr.albedoTexture; // 画像のないモデルでは null
        material.emissiveColor = GLOW;
        material.specularColor = Color3.Black();
        return material;
    }
}

function groupByRegion(items: readonly SceneryItem[]): SceneryItem[][] {
    const regions = new Map<string, SceneryItem[]>();
    for (const item of items) {
        const key = `${Math.round(item.x / REGION_SIZE)},${Math.round(item.z / REGION_SIZE)}`;
        const region = regions.get(key);
        if (region) region.push(item);
        else regions.set(key, [item]);
    }
    return [...regions.values()];
}
