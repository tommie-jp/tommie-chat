import { Color3, Mesh, VertexData, type Scene, type StandardMaterial } from "@babylonjs/core";
import type { GroundTile, GroundTiles, GroundTileViewLike } from "./GroundTiles";
import { createKitMaterial, loadKitShapes, type KitShape } from "./KitShapes";
import { CHUNK_SIZE } from "./WorldConstants";

/** Kenney の Nature Kit の地面 29 個を、並べて敷けるように形を変えた物。入手元と変更点は、同じ場所の .LICENSE.txt */
const TILES_URL = "/models/nature/ground_tiles.glb";
/** GLB の中の草の色 (docs/47 の pack.py の COLORS["grass"]) */
const KIT_GRASS = Color3.FromHexString("#6cbf55");
/** 向き 0〜3 の cos と sin。90 度刻みなので、隣のタイルと辺がぴったり合う */
const COS = [1, 0, -1, 0];
const SIN = [0, 1, 0, -1];

/** 地面に敷いたタイルの表示。種類が多くても描画回数が増えないよう、チャンクごとに 1 つのメッシュにまとめる */
export class GroundTileView implements GroundTileViewLike {
    private loading: Promise<Map<string, KitShape>> | null = null;
    private material: StandardMaterial | null = null;
    private meshes: Mesh[] = [];
    private setSeq = 0;
    private readonly grass: Color3 | null;

    constructor(
        private readonly scene: Scene,
        /** 草を塗る色 (#rrggbb)。下の地面と同じ色にすると、タイルの端が目立たない。省くと GLB の色のまま */
        grassColor?: string,
        /** 色を頂点に持つ GLB。1 マス四方の部品の名前が、タイルの model になる */
        private readonly url: string = TILES_URL,
    ) {
        this.grass = grassColor === undefined ? null : Color3.FromHexString(grassColor);
    }

    /** 今あるタイルをすべて置き換える。GLB は、初めて敷くときに 1 回だけ読み込む */
    async set(ground: GroundTiles): Promise<void> {
        const seq = ++this.setSeq;
        if (ground.tiles.length === 0) {
            this.clear();
            return;
        }
        this.loading ??= loadKitShapes(this.scene, this.url);
        try {
            const shapes = await this.loading;
            if (seq !== this.setSeq) return; // 待つ間に敷き直された
            this.clear();
            this.meshes = groupByChunk(ground, shapes).map((tiles) => this.createMesh(tiles, ground.tileSize, shapes));
        } catch (e) {
            console.warn(`GroundTileView: ${this.url} を読み込めないため、敷きません:`, e);
            this.loading = null; // 次に敷くときにやり直す
        }
    }

    private clear(): void {
        for (const mesh of this.meshes) mesh.dispose();
        this.meshes = [];
    }

    private createMesh(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>): Mesh {
        const mesh = new Mesh("groundTiles", this.scene);
        mergeTiles(tiles, tileSize, shapes, this.grass).applyToMesh(mesh);
        mesh.material = this.material ??= createKitMaterial(this.scene, "groundTiles");
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        mesh.freezeWorldMatrix();
        return mesh;
    }
}

function groupByChunk({ tileSize, tiles }: GroundTiles, shapes: Map<string, KitShape>): GroundTile[][] {
    const chunks = new Map<string, GroundTile[]>();
    const unknown = new Set<string>();
    for (const tile of tiles) {
        if (!shapes.has(tile.model)) {
            unknown.add(tile.model);
            continue;
        }
        const key = `${Math.floor(tile.x * tileSize / CHUNK_SIZE)},${Math.floor(tile.z * tileSize / CHUNK_SIZE)}`;
        const chunk = chunks.get(key);
        if (chunk) chunk.push(tile);
        else chunks.set(key, [tile]);
    }
    if (unknown.size > 0) console.warn("GroundTileView: 知らないタイルは敷きません:", [...unknown].join(", "));
    return [...chunks.values()];
}

/** 1 枚ずつの向きと場所を焼き込み、1 つの形にまとめる。横には tileSize 倍に広げ、高さは GLB のままにする。grass があれば、草をその色で塗る */
function mergeTiles(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>, grass: Color3 | null): VertexData {
    const placed = tiles.map((tile) => ({ tile, shape: shapes.get(tile.model)! }));
    const vertexCount = placed.reduce((sum, { shape }) => sum + shape.positions.length / 3, 0);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 4);
    const indices = new Uint32Array(placed.reduce((sum, { shape }) => sum + shape.indices.length, 0));
    let vertex = 0;
    let index = 0;
    for (const { tile, shape } of placed) {
        const [cos, sin] = [COS[tile.rot], SIN[tile.rot]];
        const [centerX, centerZ] = [(tile.x + 0.5) * tileSize, (tile.z + 0.5) * tileSize];
        for (let i = 0; i < shape.indices.length; i++) indices[index++] = vertex + shape.indices[i];
        for (let i = 0; i < shape.positions.length; i += 3) {
            const at = vertex * 3;
            positions[at] = centerX + (shape.positions[i] * cos + shape.positions[i + 2] * sin) * tileSize;
            positions[at + 1] = shape.positions[i + 1];
            positions[at + 2] = centerZ + (-shape.positions[i] * sin + shape.positions[i + 2] * cos) * tileSize;
            normals[at] = shape.normals[i] * cos + shape.normals[i + 2] * sin;
            normals[at + 1] = shape.normals[i + 1];
            normals[at + 2] = -shape.normals[i] * sin + shape.normals[i + 2] * cos;
            const color = i / 3 * 4;
            if (grass && isKitGrass(shape.colors, color)) grass.toArray(colors, vertex * 4);
            else for (let k = 0; k < 3; k++) colors[vertex * 4 + k] = shape.colors[color + k];
            colors[vertex * 4 + 3] = shape.colors[color + 3];
            vertex++;
        }
    }
    const data = new VertexData();
    Object.assign(data, { positions, normals, colors, indices });
    return data;
}

function isKitGrass(colors: ArrayLike<number>, at: number): boolean {
    const isSame = (value: number, want: number) => Math.abs(value - want) < 1 / 512; // 色は 1/255 刻み
    return isSame(colors[at], KIT_GRASS.r) && isSame(colors[at + 1], KIT_GRASS.g) && isSame(colors[at + 2], KIT_GRASS.b);
}
