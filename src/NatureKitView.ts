import { Color3, ImportMeshAsync, Mesh, StandardMaterial, VertexData, type Ray, type Scene } from "@babylonjs/core";
import { createPickShape, pickItem, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** Kenney の Nature Kit の 329 個を 1 つにまとめた物。入手元とライセンスは、同じ場所の .LICENSE.txt */
const KIT_URL = "/models/nature/nature_kit.glb";
/** KayKit の RPG のアイテム (剣、ポーションなど) を 1 つにまとめた物 */
export const ITEMS_URL = "/models/items/items.glb";
/** この大きさ (マス) の区画ごとに 1 つのメッシュにまとめる。画面に入らない区画は描かれない */
const TILE_SIZE = 24;
/** 影の側が暗く沈まないように足す明るさ。SceneryModel とそろえる */
const GLOW = new Color3(0.05, 0.05, 0.05);

interface Shape {
    positions: ArrayLike<number>;
    normals: ArrayLike<number>;
    colors: ArrayLike<number>;
    indices: ArrayLike<number>;
    pick: PickShape;
}

/** 何種類ものモデルを 1 つにまとめた GLB (Nature Kit など) の飾り。種類が多くても描画回数が増えないよう、色を頂点に持たせ、近くの物を 1 つのメッシュにまとめる */
export class NatureKitView implements SceneryModelView {
    private loading: Promise<Map<string, Shape>> | null = null;
    private material: StandardMaterial | null = null;
    private meshes: Mesh[] = [];
    private items: readonly SceneryItem[] = [];
    private shapes: Map<string, Shape> | null = null;
    private setSeq = 0;

    constructor(
        private readonly scene: Scene,
        /** 色を頂点に持つ GLB。部品の名前が、飾りの model になる */
        private readonly url: string = KIT_URL,
    ) {}

    /** 今ある物をすべて置き換える。GLB は、初めて置くときに 1 回だけ読み込む */
    async set(items: readonly SceneryItem[]): Promise<void> {
        const seq = ++this.setSeq;
        if (items.length === 0) {
            this.clear();
            return;
        }
        this.loading ??= this.loadShapes();
        try {
            const shapes = await this.loading;
            if (seq !== this.setSeq) return; // 待つ間に置き直された
            this.clear();
            this.items = items;
            this.shapes = shapes;
            this.meshes = groupByTile(items, shapes).map((tile) => this.createMesh(tile, shapes));
        } catch (e) {
            console.warn(`NatureKitView: ${this.url} を読み込めないため、出しません:`, e);
            this.loading = null; // 次に置くときにやり直す
        }
    }

    private clear(): void {
        for (const mesh of this.meshes) mesh.dispose();
        this.meshes = [];
        this.items = [];
    }

    pick(ray: Ray): SceneryHit | null {
        return pickItem(ray, this.items, (item) => this.shapes?.get(item.model ?? "")?.pick);
    }

    private async loadShapes(): Promise<Map<string, Shape>> {
        const { meshes } = await ImportMeshAsync(this.url, this.scene);
        const shapes = new Map<string, Shape>();
        for (const mesh of meshes) {
            if (!(mesh instanceof Mesh) || mesh.getTotalVertices() === 0) continue;
            mesh.bakeTransformIntoVertices(mesh.computeWorldMatrix(true)); // 左右の反転を形に焼き込む
            mesh.flipFaces(); // glTF の面の表裏を、Babylon.js が作るメッシュと同じ向きにする
            const { positions, normals, colors, indices } = VertexData.ExtractFromMesh(mesh, true, true);
            if (!positions || !normals || !colors || !indices) continue;
            shapes.set(mesh.name, { positions, normals, colors, indices, pick: createPickShape([{ positions, indices }]) });
        }
        for (const mesh of [...meshes]) mesh.dispose(false, true);
        return shapes;
    }

    private createMesh(items: readonly SceneryItem[], shapes: Map<string, Shape>): Mesh {
        const mesh = new Mesh("natureKit", this.scene);
        mergeItems(items, shapes).applyToMesh(mesh);
        mesh.material = this.material ??= this.createMaterial();
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        mesh.freezeWorldMatrix();
        return mesh;
    }

    private createMaterial(): StandardMaterial {
        const material = new StandardMaterial("natureKit", this.scene); // 色は頂点の色が掛かる
        material.emissiveColor = GLOW;
        material.specularColor = Color3.Black();
        return material;
    }
}

function groupByTile(items: readonly SceneryItem[], shapes: Map<string, Shape>): SceneryItem[][] {
    const tiles = new Map<string, SceneryItem[]>();
    const unknown = new Set<string>();
    for (const item of items) {
        if (!shapes.has(item.model ?? "")) {
            unknown.add(item.model ?? "(名前なし)");
            continue;
        }
        const key = `${Math.floor(item.x / TILE_SIZE)},${Math.floor(item.z / TILE_SIZE)}`;
        const tile = tiles.get(key);
        if (tile) tile.push(item);
        else tiles.set(key, [item]);
    }
    if (unknown.size > 0) console.warn("NatureKitView: 知らないモデルは出しません:", [...unknown].join(", "));
    return [...tiles.values()];
}

/** 1 個ずつの大きさ・向き・場所・色を焼き込み、1 つの形にまとめる */
function mergeItems(items: readonly SceneryItem[], shapes: Map<string, Shape>): VertexData {
    const placed = items.map((item) => ({ item, shape: shapes.get(item.model!)! }));
    const vertexCount = placed.reduce((sum, { shape }) => sum + shape.positions.length / 3, 0);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 4);
    const indices = new Uint32Array(placed.reduce((sum, { shape }) => sum + shape.indices.length, 0));
    let vertex = 0;
    let index = 0;
    for (const { item, shape } of placed) {
        const [sin, cos] = [Math.sin(item.rot), Math.cos(item.rot)];
        const { r, g, b } = Color3.FromHexString(item.color);
        const tint = [r, g, b, 1];
        for (let i = 0; i < shape.indices.length; i++) indices[index++] = vertex + shape.indices[i];
        for (let i = 0; i < shape.positions.length; i += 3) {
            const at = vertex * 3;
            const [x, z] = [shape.positions[i] * item.scale, shape.positions[i + 2] * item.scale];
            positions[at] = item.x + x * cos + z * sin;
            positions[at + 1] = shape.positions[i + 1] * item.scale;
            positions[at + 2] = item.z - x * sin + z * cos;
            normals[at] = shape.normals[i] * cos + shape.normals[i + 2] * sin;
            normals[at + 1] = shape.normals[i + 1];
            normals[at + 2] = -shape.normals[i] * sin + shape.normals[i + 2] * cos;
            for (let k = 0; k < 4; k++) colors[vertex * 4 + k] = shape.colors[i / 3 * 4 + k] * tint[k];
            vertex++;
        }
    }
    const data = new VertexData();
    Object.assign(data, { positions, normals, colors, indices });
    return data;
}
