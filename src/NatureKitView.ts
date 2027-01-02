import { Color3, Mesh, VertexData, type Ray, type Scene, type StandardMaterial, type Texture } from "@babylonjs/core";
import { createKitMaterial, loadKitShapes, type KitShape } from "./KitShapes";
import { LEAVES_MEAN, leafUv, WHITE_UV, type LeafUv } from "./LeafTexture";
import { pickItem, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SeeThroughModels } from "./SeeThroughView";
import type { SceneryItem } from "./ScenerySystem";

/** Kenney の Nature Kit の 329 個を 1 つにまとめた物。入手元とライセンスは、同じ場所の .LICENSE.txt */
export const KIT_URL = "/models/nature/nature_kit.glb";
/** KayKit の RPG のアイテム (剣、ポーションなど) を 1 つにまとめた物 */
export const ITEMS_URL = "/models/items/items.glb";
/** KayKit の町の建物と小物 (城、酒場、武器屋など) を 1 つにまとめた物 */
export const TOWN_URL = "/models/town/town.glb";
/** この大きさ (マス) の区画ごとに 1 つのメッシュにまとめる。画面に入らない区画は描かれない。区画の中心は原点にそろえ、開始地点のまわりが 1 区画に収まるようにする */
const TILE_SIZE = 24;
/** Nature Kit の木の葉の色。明るい緑・暗い緑・紅葉の 3 色だけで、幹にはどれも使われていない */
const LEAF_COLORS = ["#5fbf4a", "#2f7d3a", "#e08a35"].map((hex) => Color3.FromHexString(hex));
/** GLB の色は 1/255 刻みなので、これより近ければ同じ色 */
const SAME_COLOR = 0.5 / 255;

/** 1 つのメッシュと、そこにまとめた物 */
export interface KitPart {
    mesh: Mesh;
    items: readonly SceneryItem[];
}

/** 何種類ものモデルを 1 つにまとめた GLB (Nature Kit など) の飾り。種類が多くても描画回数が増えないよう、色を頂点に持たせ、近くの物を 1 つのメッシュにまとめる */
export class NatureKitView implements SeeThroughModels {
    private loading: Promise<Map<string, KitShape>> | null = null;
    private material: StandardMaterial | null = null;
    private placed: readonly KitPart[] = [];
    private items: readonly SceneryItem[] = [];
    private shapes: Map<string, KitShape> | null = null;
    private leafTexture: Texture | null = null;
    private setSeq = 0;
    /** takeOut で、まとめたメッシュから抜き出してある物 */
    private readonly takenOut = new Map<SceneryItem, Mesh>();

    constructor(
        private readonly scene: Scene,
        /** 色を頂点に持つ GLB。部品の名前が、飾りの model になる */
        private readonly url: string = KIT_URL,
        /** まとめる広さ。木のように離れて立つ物だけなら、広くして描画回数を減らす。null なら、まとめずに 1 個ずつ描く */
        private readonly tileSize: number | null = TILE_SIZE,
        /** 木 (kind が tree) の葉に貼る模様を読み込む。読めなければ null を返す。貼らないなら null */
        private readonly loadLeafTexture: ((scene: Scene) => Promise<Texture | null>) | null = null,
    ) {}

    /** 今出しているメッシュ */
    get parts(): readonly KitPart[] {
        return this.placed;
    }

    /** item の、倍率 1 のときの形。まだ読み込んでいなければ undefined */
    shapeOf(item: SceneryItem): PickShape | undefined {
        return this.shapes?.get(item.model ?? "")?.pick;
    }

    /** 今ある物をすべて置き換える。GLB は、初めて置くときに 1 回だけ読み込む */
    async set(items: readonly SceneryItem[]): Promise<void> {
        const seq = ++this.setSeq;
        if (items.length === 0) {
            this.clear();
            return;
        }
        this.loading ??= loadKitShapes(this.scene, this.url);
        try {
            const [shapes, leafTexture] = await Promise.all([this.loading, this.leafTexture ?? this.loadLeafTexture?.(this.scene) ?? null]);
            if (seq !== this.setSeq) { // 待つ間に置き直された
                if (leafTexture !== this.leafTexture) leafTexture?.dispose();
                return;
            }
            this.clear();
            this.useLeafTexture(leafTexture);
            this.items = items;
            this.shapes = shapes;
            this.placed = groupByTile(items, shapes, this.tileSize).map((tile) => ({ mesh: this.createMesh(tile, shapes), items: tile }));
        } catch (e) {
            console.warn(`NatureKitView: ${this.url} を読み込めないため、出しません:`, e);
            this.loading = null; // 次に置くときにやり直す
        }
    }

    /** 出している item を、まとめたメッシュから抜き出し、それだけのメッシュにする。もともと 1 個だけのメッシュなら、そのまま返す */
    takeOut(item: SceneryItem): readonly Mesh[] {
        const part = this.partOf(item);
        if (part.items.length === 1) return [part.mesh];
        const mesh = this.takenOut.get(item) ?? this.createMesh([item], this.shapes!);
        this.takenOut.set(item, mesh);
        this.redraw(part);
        return [mesh];
    }

    /** takeOut した item を、まとめたメッシュへ戻す */
    putBack(item: SceneryItem): void {
        const mesh = this.takenOut.get(item);
        if (!mesh) return;
        mesh.dispose();
        this.takenOut.delete(item);
        this.redraw(this.partOf(item));
    }

    private partOf(item: SceneryItem): KitPart {
        const part = this.placed.find(({ items }) => items.includes(item));
        if (!part) throw new Error(`NatureKitView: 出していない物です: ${item.model}`);
        return part;
    }

    /** 抜き出した物を除いて、まとめたメッシュを描き直す。頂点はそのままで、面の番号だけを変える */
    private redraw({ mesh, items }: KitPart): void {
        mesh.updateIndices(mergeIndices(items, this.shapes!, (item) => this.takenOut.has(item)));
    }

    private clear(): void {
        for (const mesh of this.takenOut.values()) mesh.dispose();
        this.takenOut.clear();
        for (const { mesh } of this.placed) mesh.dispose();
        this.placed = [];
        this.items = [];
    }

    pick(ray: Ray): SceneryHit | null {
        return pickItem(ray, this.items, (item) => this.shapeOf(item));
    }

    /** 読み直して模様が付いたときは、材質も作り直す。元の材質は、薄くするときの複製の元として覚えられている */
    private useLeafTexture(texture: Texture | null): void {
        if (this.material && texture === this.leafTexture) return;
        this.leafTexture = texture;
        this.material = createKitMaterial(this.scene, "natureKit");
        this.material.diffuseTexture = texture;
    }

    private createMesh(items: readonly SceneryItem[], shapes: Map<string, KitShape>): Mesh {
        const mesh = new Mesh("natureKit", this.scene);
        mergeItems(items, shapes, this.leafTexture !== null).applyToMesh(mesh);
        mesh.material = this.material;
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        mesh.freezeWorldMatrix();
        return mesh;
    }
}

function groupByTile(items: readonly SceneryItem[], shapes: Map<string, KitShape>, tileSize: number | null): SceneryItem[][] {
    const tiles = new Map<string, SceneryItem[]>();
    const unknown = new Set<string>();
    for (const item of items) {
        if (!shapes.has(item.model ?? "")) {
            unknown.add(item.model ?? "(名前なし)");
            continue;
        }
        const key = tileSize === null ? `${tiles.size}` : `${Math.round(item.x / tileSize)},${Math.round(item.z / tileSize)}`;
        const tile = tiles.get(key);
        if (tile) tile.push(item);
        else tiles.set(key, [item]);
    }
    if (unknown.size > 0) console.warn("NatureKitView: 知らないモデルは出しません:", [...unknown].join(", "));
    return [...tiles.values()];
}

/** 頂点の色 (colors の at 番目から) が、木の葉の色か */
export function isLeafColor(colors: ArrayLike<number>, at: number): boolean {
    return LEAF_COLORS.some(({ r, g, b }) =>
        Math.abs(colors[at] - r) < SAME_COLOR && Math.abs(colors[at + 1] - g) < SAME_COLOR && Math.abs(colors[at + 2] - b) < SAME_COLOR);
}

/** まとめた形の、面の番号。isHidden の物は、長さを変えずに、つぶれた (見えない) 面にする */
function mergeIndices(items: readonly SceneryItem[], shapes: Map<string, KitShape>, isHidden: (item: SceneryItem) => boolean = () => false): Uint32Array {
    const ownShapes = items.map((item) => shapes.get(item.model!)!);
    const merged = new Uint32Array(ownShapes.reduce((sum, { indices }) => sum + indices.length, 0));
    let [at, firstVertex] = [0, 0];
    ownShapes.forEach(({ indices, positions }, n) => {
        if (!isHidden(items[n])) {
            for (let i = 0; i < indices.length; i++) merged[at + i] = firstVertex + indices[i];
        }
        at += indices.length;
        firstVertex += positions.length / 3;
    });
    return merged;
}

/** 1 個ずつの大きさ・向き・場所・色を焼き込み、1 つの形にまとめる */
function mergeItems(items: readonly SceneryItem[], shapes: Map<string, KitShape>, hasLeafTexture: boolean): VertexData {
    const placed = items.map((item) => ({ item, shape: shapes.get(item.model!)! }));
    const vertexCount = placed.reduce((sum, { shape }) => sum + shape.positions.length / 3, 0);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 4);
    const uvs: LeafUv[] = [];
    const leafGain = hasLeafTexture ? 1 / LEAVES_MEAN : 1; // 画像を掛けると暗くなる分
    let vertex = 0;
    for (const { item, shape } of placed) {
        const [sin, cos] = [Math.sin(item.rot), Math.cos(item.rot)];
        const { r, g, b } = Color3.FromHexString(item.color);
        const tint = [r, g, b, 1];
        const leafTint = [r * leafGain, g * leafGain, b * leafGain, 1];
        const isTree = item.kind === "tree"; // 木は、色を掛けると幹まで変わり、暗くしかならないので、葉の色を置き換える
        for (let i = 0; i < shape.positions.length; i += 3) {
            const at = vertex * 3;
            const [x, z] = [shape.positions[i] * item.scale, shape.positions[i + 2] * item.scale];
            positions[at] = item.x + x * cos + z * sin;
            positions[at + 1] = shape.positions[i + 1] * item.scale;
            positions[at + 2] = item.z - x * sin + z * cos;
            normals[at] = shape.normals[i] * cos + shape.normals[i + 2] * sin;
            normals[at + 1] = shape.normals[i + 1];
            normals[at + 2] = -shape.normals[i] * sin + shape.normals[i + 2] * cos;
            const from = i / 3 * 4;
            const isLeaf = isTree && isLeafColor(shape.colors, from);
            // 木の根元から測る。原点から測ると、遠い木ほど、法線の少しの違いで模様が大きく伸びる
            if (hasLeafTexture) {
                const [nx, ny, nz] = normals.subarray(at, at + 3);
                uvs.push(isLeaf ? leafUv(positions[at] - item.x, positions[at + 1], positions[at + 2] - item.z, nx, ny, nz) : WHITE_UV);
            }
            for (let k = 0; k < 4; k++) {
                const own = shape.colors[from + k];
                colors[vertex * 4 + k] = isTree ? (isLeaf ? leafTint[k] : own) : own * tint[k];
            }
            vertex++;
        }
    }
    const data = new VertexData();
    Object.assign(data, { positions, normals, colors, indices: mergeIndices(items, shapes), ...(hasLeafTexture && { uvs: new Float32Array(uvs.flat()) }) });
    return data;
}
