import {
    Color3, ImportMeshAsync, Matrix, Mesh, PBRMaterial, Quaternion, StandardMaterial, Vector3, VertexBuffer, type AbstractMesh, type Ray, type Scene,
} from "@babylonjs/core";
import { createPickShape, pickItem, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SeeThroughModels } from "./SeeThroughView";
import type { SceneryItem } from "./ScenerySystem";
import { TOP_PAINT, type TopShape } from "./TopView";

/** 1 個ずつ色を変える部品の、GLB の中での材質名 */
const TINT_MATERIAL = "tint";
/** 影の側が暗く沈まないように足す明るさ */
const GLOW = new Color3(0.05, 0.05, 0.05);
const UP = Vector3.Up();
/** 画像で色を付けた部品を、ミニマップに塗る色。画像の色は読まず、木や石に近い色にする */
const TEXTURED_TOP_COLOR = [0.55, 0.47, 0.38];
/** この大きさ (マス) の区画ごとに分けて描く。画面に入らない区画は描かれない。区画の中心は原点にそろえ、開始地点のまわりが 1 区画に収まるようにする */
const REGION_SIZE = 100;

/** 1 種類の飾り。GLB を 1 回だけ読み、近くの物は、いくつ置いても部品の数だけの描画で済ませる (thin instance) */
export class SceneryModel implements SeeThroughModels {
    /** GLB の部品。複製の元にするだけで、これ自体は描かない */
    private sources: Mesh[] = [];
    private placed: readonly { items: readonly SceneryItem[]; meshes: readonly Mesh[] }[] = [];
    private shape: PickShape | undefined;
    private loading: Promise<void> | null = null;
    private items: readonly SceneryItem[] = [];

    constructor(
        private readonly scene: Scene,
        /** 素材の入手元とライセンスは、同じ場所の .LICENSE.txt */
        private readonly url: string,
        /** まとめる広さ。null なら、まとめずに 1 個ずつ描く。SeeThroughView で透かす物は null にする */
        private readonly regionSize: number | null = REGION_SIZE,
    ) {}

    get parts(): SeeThroughModels["parts"] {
        return this.placed;
    }

    shapeOf(): PickShape | undefined {
        return this.shape;
    }

    /** 1 個ずつ描いているときだけ使える */
    takeOut(item: SceneryItem): readonly Mesh[] {
        const part = this.placed.find(({ items }) => items.includes(item));
        if (part?.items.length !== 1) throw new Error(`SceneryModel: 1 個ずつ描いていない物は抜き出せません: ${item.kind}`);
        return part.meshes;
    }

    putBack(): void { /* 抜き出していないので、戻す物もない */ }

    /** 今ある物をすべて置き換える。GLB は、初めて置くときに読み込む */
    async set(items: readonly SceneryItem[]): Promise<void> {
        this.items = items;
        if (items.length > 0) {
            try {
                await this.load();
            } catch (e) {
                console.warn(`SceneryModel: ${this.url} を読み込めないため、出しません:`, e);
                return;
            }
        }
        this.place(); // 読み込みを待つ間に変わっていたら、新しいほうを置く
    }

    pick(ray: Ray): SceneryHit | null {
        return pickItem(ray, this.items, () => this.shape);
    }

    /** ミニマップに描くための形 (倍率 1)。色は材質の色で、tint の部品には、置いた物の色を掛ける。GLB は、まだなら読み込む (表示と共有する) */
    async loadTopShape(): Promise<TopShape> {
        await this.load();
        const positions: number[] = [];
        const indices: number[] = [];
        const colors: number[] = [];
        const paints: number[] = [];
        for (const part of this.sources) {
            const first = positions.length / 3;
            const material = part.material as StandardMaterial;
            const [r, g, b] = material.diffuseTexture ? TEXTURED_TOP_COLOR : material.diffuseColor.asArray();
            const paint = material.name === TINT_MATERIAL ? TOP_PAINT.tinted : TOP_PAINT.plain;
            for (const value of part.getVerticesData(VertexBuffer.PositionKind) ?? []) positions.push(value);
            for (const index of part.getIndices() ?? []) indices.push(first + index);
            for (let vertex = first; vertex < positions.length / 3; vertex++) {
                colors.push(r, g, b, 1);
                paints.push(paint);
            }
        }
        return { positions, indices, colors, paints };
    }

    private place(): void {
        for (const mesh of this.placed.flatMap(({ meshes }) => meshes)) mesh.dispose();
        this.placed = groupByRegion(this.items, this.regionSize).map((items) => ({ items, meshes: this.createRegion(items) }));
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
        return this.sources.map((part) => {
            const mesh = part.clone(part.name);
            mesh.makeGeometryUnique(); // 置き場所は形と一緒に持たれるので、区画どうしで形を共有できない
            mesh.thinInstanceSetBuffer("matrix", matrices, 16);
            if (mesh.material?.name === TINT_MATERIAL) mesh.thinInstanceSetBuffer("color", colors, 4);
            mesh.thinInstanceRefreshBoundingInfo(true);
            mesh.setEnabled(true);
            return mesh;
        });
    }

    /** GLB を 1 回だけ読み込む */
    private load(): Promise<void> {
        return this.loading ??= this.loadParts().catch((e: unknown) => {
            this.loading = null; // 次に頼まれたときにやり直す
            throw e;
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
        this.sources = parts;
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

function groupByRegion(items: readonly SceneryItem[], regionSize: number | null): SceneryItem[][] {
    if (regionSize === null) return items.map((item) => [item]);
    const regions = new Map<string, SceneryItem[]>();
    for (const item of items) {
        const key = `${Math.round(item.x / regionSize)},${Math.round(item.z / regionSize)}`;
        const region = regions.get(key);
        if (region) region.push(item);
        else regions.set(key, [item]);
    }
    return [...regions.values()];
}
