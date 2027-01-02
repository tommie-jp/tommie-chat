import { Color3, Mesh, Texture, VertexData, type Scene, type StandardMaterial } from "@babylonjs/core";
import { DefaultGroundLayer } from "./DefaultGroundLayer";
import { dirtUv, grassUv, isAtlasPath, pathUv, WHITE_UV, type GroundUv } from "./GroundAtlas";
import type { GroundTile, GroundTiles, GroundTileViewLike, TilePosition } from "./GroundTiles";
import { GroundWater, takeWater } from "./GroundWater";
import { createFlatKitMaterial, loadKitShapes, type KitShape } from "./KitShapes";
import { CHUNK_SIZE } from "./WorldConstants";

/** Kenney の Nature Kit の地面 29 個を、並べて敷けるように形を変えた物。入手元と変更点は、同じ場所の .LICENSE.txt */
export const TILES_URL = "/models/nature/ground_tiles.glb";
/** GLB の中の草の色 (docs/47 の pack.py の COLORS["grass"]) */
const KIT_GRASS = Color3.FromHexString("#6cbf55");
/** GLB の中の土の色。川岸の上の面と、暗い側面 */
const KIT_DIRT = Color3.FromHexString("#a87850");
const KIT_DIRT_DARK = Color3.FromHexString("#865c3c");
/** GLB の中の水の色 (docs/47 の pack.py の COLORS["water"]) */
const KIT_WATER = Color3.FromHexString("#7fd0ee");
/** 土の絵を貼るとき、川岸の側面を暗くする割合 */
const BANK_SHADE = 0.8;
/** 草を 1 枚おきに暗くする割合。市松模様にして、物のない所でも奥行きと、歩いて進んだ分が分かるようにする */
const CHECKER_SHADE = 0.96;
/** 絵を貼るとき、道のタイルに使う平らな形 */
const FLAT_MODEL = "tile_grass";
/** 地面を斜めから見ても、遠くの絵がぼやけにくくする度合い */
const ATLAS_ANISOTROPY = 8;
/** 向き 0〜3 の cos と sin。90 度刻みなので、隣のタイルと辺がぴったり合う */
const COS = [1, 0, -1, 0];
const SIN = [0, 1, 0, -1];

/**
 * 地面のタイルの表示。敷いたタイルはチャンクごとに 1 つのメッシュにまとめ、残りは部屋の全面をデフォルトのタイルで埋める。
 * 絵を貼るときは、水の面だけを別のメッシュに分け、動く水の絵 (GroundWater) を貼る。
 * 入室のときは全部を作り (set)、タイルが変わったときは、そのチャンクと草の区画だけを作り直す (patch)
 */
export class GroundTileView implements GroundTileViewLike {
    private loading: Promise<Map<string, KitShape>> | null = null;
    private material: StandardMaterial | null = null;
    /** 貼る絵。読み込む前と、読み込めなかったときは null で、頂点の色だけで描く */
    private atlas: Texture | null = null;
    /** 水面の絵。地面に絵を貼らないときは null で、水も頂点の色だけで描く */
    private readonly water: GroundWater | null;
    /** チャンクの位置 → そのチャンクに敷いたタイルのメッシュ。水のメッシュは、この子にする */
    private meshes = new Map<string, Mesh>();
    private setSeq = 0;
    /** 最後に全部を作り終えたときの状態。作っている途中と、何も敷いていないときは null で、patch できない */
    private built: { seq: number; tileSize: number; defaultTile: string | null; roomSize: number; shapes: Map<string, KitShape> } | null = null;
    private readonly grass: Color3 | null;
    private readonly defaultLayer: DefaultGroundLayer;

    constructor(
        private readonly scene: Scene,
        /** 今いる部屋の一辺の長さ (マス)。デフォルトのタイルを、この広さに敷き詰める */
        private readonly getRoomSize: () => number,
        /** 草を塗る色 (#rrggbb)。下の地面と同じ色にすると、タイルの端が目立たない。省くと GLB の色のまま */
        grassColor?: string,
        /** 部屋の全面をタイルで覆ったら true、覆わなくなったら false で呼ぶ。下の平面を描かずに済ませるために使う */
        private readonly onCover: (isCovered: boolean) => void = () => {},
        /** 色を頂点に持つ GLB。1 マス四方の部品の名前が、タイルの model になる */
        private readonly url: string = TILES_URL,
        /** 草と道に貼る絵 (GroundAtlas)。省くと、頂点の色だけで描く。貼るときは、水面にも水の絵を貼る */
        private readonly atlasUrl: string | null = null,
    ) {
        this.grass = grassColor === undefined ? null : Color3.FromHexString(grassColor);
        this.defaultLayer = new DefaultGroundLayer(scene);
        this.water = atlasUrl === null ? null : new GroundWater(scene);
    }

    /** 今あるタイルをすべて置き換える。GLB は、初めて敷くときに 1 回だけ読み込む */
    async set(ground: GroundTiles): Promise<void> {
        const seq = ++this.setSeq;
        this.built = null;
        if (ground.tiles.length === 0 && ground.defaultTile === null) {
            this.clear();
            return;
        }
        this.loading ??= loadKitShapes(this.scene, this.url);
        try {
            // 水の絵は、草と道の絵と同時に読む。小さいので、待つ時間はほぼ延びない
            const [shapes] = await Promise.all([this.loading, this.loadAtlas(), this.water?.load()]);
            if (seq !== this.setSeq) return; // 待つ間に敷き直された
            this.clear();
            const chunks = groupByChunk(ground, shapes);
            for (const [key, tiles] of chunks) this.meshes.set(key, this.createMesh(tiles, ground.tileSize, shapes));
            this.setDefault(ground, [...chunks.values()].flat(), shapes);
            this.built = { seq, tileSize: ground.tileSize, defaultTile: ground.defaultTile, roomSize: this.getRoomSize(), shapes };
        } catch (e) {
            console.warn(`GroundTileView: ${this.url} を読み込めないため、敷きません:`, e);
            this.loading = null; // 次に敷くときにやり直す
        }
    }

    /**
     * changed の位置のタイルだけが変わったときに、そのチャンクのメッシュと、草の区画だけを作り直す。ground は変わった後の全部。
     * 全部を作っている途中か、タイルの大きさなどが前と違えば、全部を作り直す
     */
    patch(ground: GroundTiles, changed: readonly TilePosition[]): Promise<void> | void {
        const built = this.built;
        if (!built || built.seq !== this.setSeq || built.tileSize !== ground.tileSize || built.defaultTile !== ground.defaultTile || built.roomSize !== this.getRoomSize()) {
            return this.set(ground);
        }
        const keys = new Set(changed.map((tile) => chunkKey(tile, ground.tileSize)));
        const chunks = groupByChunk(ground, built.shapes, keys);
        for (const key of keys) {
            this.meshes.get(key)?.dispose();
            this.meshes.delete(key);
            const tiles = chunks.get(key);
            if (tiles) this.meshes.set(key, this.createMesh(tiles, ground.tileSize, built.shapes));
        }
        if (ground.defaultTile !== null && built.shapes.has(ground.defaultTile)) {
            this.defaultLayer.patch(ground.tiles.filter((tile) => built.shapes.has(tile.model)), changed);
        }
    }

    private clear(): void {
        for (const mesh of this.meshes.values()) mesh.dispose();
        this.meshes.clear();
        this.defaultLayer.clear();
        this.onCover(false);
    }

    private setDefault({ tileSize, defaultTile }: GroundTiles, laid: readonly GroundTile[], shapes: Map<string, KitShape>): void {
        if (defaultTile === null) return;
        if (!shapes.has(defaultTile)) {
            console.warn("GroundTileView: デフォルトのタイルが知らない名前なので、敷き詰めません:", defaultTile);
            return;
        }
        this.defaultLayer.set({
            // デフォルトのタイルは草 (サーバーの groundDefaultModel) で水がないので、水の面は分けない
            bake: (positions) => this.merge(positions.map(({ x, z }) => ({ x, z, model: defaultTile, rot: 0 })), tileSize, shapes),
            material: this.getMaterial(), tileSize, roomSize: this.getRoomSize(), laid,
        });
        this.onCover(true);
    }

    private getMaterial(): StandardMaterial {
        this.material ??= createFlatKitMaterial(this.scene, "groundTiles");
        this.material.diffuseTexture = this.atlas;
        return this.material;
    }

    /** 絵を読み込む。読めなければ今回は絵なしで敷き、次に敷くときにやり直す */
    private async loadAtlas(): Promise<void> {
        const url = this.atlasUrl;
        if (url === null || this.atlas) return;
        let atlas!: Texture;
        const isLoaded = await new Promise<boolean>((resolve) => {
            atlas = new Texture(url, this.scene, {
                samplingMode: Texture.NEAREST_LINEAR_MIPLINEAR, // 近くではドットをくっきり、遠くではちらつかせない
                onLoad: () => resolve(true),
                onError: (message) => {
                    console.warn(`GroundTileView: ${url} を読み込めないため、絵を貼らずに敷きます:`, message);
                    resolve(false);
                },
            });
        });
        if (!isLoaded || this.atlas) { // 待つ間に、別の呼び出しが読み終えていることがある
            atlas.dispose();
            return;
        }
        atlas.anisotropicFilteringLevel = ATLAS_ANISOTROPY;
        this.atlas = atlas;
    }

    private merge(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>): VertexData {
        return this.atlas === null ? mergeTiles(tiles, tileSize, shapes, this.grass) : mergePictureTiles(tiles, tileSize, shapes);
    }

    private createMesh(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>): Mesh {
        const data = this.merge(tiles, tileSize, shapes);
        const water = this.atlas !== null && this.water?.isReady ? this.water : null; // 草と道の絵がないときは、水も色のままにする
        const colors = data.colors!; // merge は、いつも頂点の色を作る
        const wet = water && takeWater(data, tileSize, (vertex) => isKitColor(colors, vertex * 4, KIT_WATER));
        if (wet) data.indices = wet.rest; // 水の頂点は残るが、どの三角形も使わない
        const mesh = this.toMesh("groundTiles", data, this.getMaterial());
        if (water && wet) this.toMesh("groundWater", wet.water, water.getMaterial(), mesh);
        return mesh;
    }

    /** parent があれば、その子にする。parent を消すと、一緒に消える */
    private toMesh(name: string, data: VertexData, material: StandardMaterial, parent?: Mesh): Mesh {
        const mesh = new Mesh(name, this.scene, parent);
        data.applyToMesh(mesh);
        mesh.material = material;
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        mesh.freezeWorldMatrix();
        return mesh;
    }
}

function chunkKey({ x, z }: TilePosition, tileSize: number): string {
    return `${Math.floor(x * tileSize / CHUNK_SIZE)},${Math.floor(z * tileSize / CHUNK_SIZE)}`;
}

/** タイルを、チャンクの位置ごとに分ける。only があれば、そのチャンクの分だけを集める。形を知らないタイルは除く */
function groupByChunk({ tileSize, tiles }: GroundTiles, shapes: Map<string, KitShape>, only?: ReadonlySet<string>): Map<string, GroundTile[]> {
    const chunks = new Map<string, GroundTile[]>();
    const unknown = new Set<string>();
    for (const tile of tiles) {
        const key = chunkKey(tile, tileSize);
        if (only && !only.has(key)) continue;
        if (!shapes.has(tile.model)) {
            unknown.add(tile.model);
            continue;
        }
        const chunk = chunks.get(key);
        if (chunk) chunk.push(tile);
        else chunks.set(key, [tile]);
    }
    if (unknown.size > 0) console.warn("GroundTileView: 知らないタイルは敷きません:", [...unknown].join(", "));
    return chunks;
}

/** 1 枚ずつの向きと場所を焼き込み、1 つの形にまとめる。横には tileSize 倍に広げ、高さは GLB のままにする。grass があれば、草をその色の市松模様で塗る */
function mergeTiles(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>, grass: Color3 | null): VertexData {
    const placed = tiles.map((tile) => ({ tile, shape: shapes.get(tile.model)! }));
    const vertexCount = placed.reduce((sum, { shape }) => sum + shape.positions.length / 3, 0);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 4);
    const indices = new Uint32Array(placed.reduce((sum, { shape }) => sum + shape.indices.length, 0));
    const darkGrass = grass?.scale(CHECKER_SHADE) ?? null;
    let vertex = 0;
    let index = 0;
    for (const { tile, shape } of placed) {
        const [cos, sin] = [COS[tile.rot], SIN[tile.rot]];
        const paint = (tile.x + tile.z) % 2 === 0 ? grass : darkGrass;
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
            if (paint && isKitGrass(shape.colors, color)) paint.toArray(colors, vertex * 4);
            else for (let k = 0; k < 3; k++) colors[vertex * 4 + k] = shape.colors[color + k];
            colors[vertex * 4 + 3] = shape.colors[color + 3];
            vertex++;
        }
    }
    const data = new VertexData();
    Object.assign(data, { positions, normals, colors, indices });
    return data;
}

/** 草と道に絵を貼る。道は平らな形に置き換える。川と湖は形を残し、草の所に草の絵、岸に土の絵を貼って、水と石は元の色のままにする。水の面は、この後 createMesh が別のメッシュに分ける */
function mergePictureTiles(tiles: readonly GroundTile[], tileSize: number, shapes: Map<string, KitShape>): VertexData {
    const flat = shapes.get(FLAT_MODEL);
    if (!flat) throw new Error(`${FLAT_MODEL} がありません`);
    const picked = new Map(shapes);
    for (const { model } of tiles) if (isAtlasPath(model)) picked.set(model, flat);
    const data = mergeTiles(tiles, tileSize, picked, Color3.White()); // 草は白く塗り、絵の色をそのまま出す
    const positions = data.positions!;
    const colors = data.colors as Float32Array;
    const uvs = new Float32Array(positions.length / 3 * 2);
    let vertex = 0;
    for (const tile of tiles) {
        const { positions: shape, colors: kitColors } = picked.get(tile.model)!;
        for (let i = 0; i < shape.length / 3; i++, vertex++) {
            const [x, z] = [positions[vertex * 3] / tileSize - tile.x, positions[vertex * 3 + 2] / tileSize - tile.z];
            const { uv, shade } = pictureAt(tile, kitColors, i * 4, x, z);
            if (shade !== null) colors.fill(shade, vertex * 4, vertex * 4 + 3);
            uvs.set(uv, vertex * 2);
        }
    }
    data.uvs = uvs;
    return data;
}

/** 頂点に貼る絵の場所と、絵に掛ける明るさ。shade が null なら、頂点の色をそのまま出す */
function pictureAt(tile: GroundTile, colors: ArrayLike<number>, at: number, x: number, z: number): { uv: GroundUv; shade: number | null } {
    if (isAtlasPath(tile.model)) return { uv: pathUv(tile.model, tile.rot, x, z), shade: 1 };
    if (isKitGrass(colors, at)) return { uv: grassUv(x, z), shade: 1 };
    if (isKitColor(colors, at, KIT_DIRT)) return { uv: dirtUv(x, z), shade: 1 };
    if (isKitColor(colors, at, KIT_DIRT_DARK)) return { uv: dirtUv(x, z), shade: BANK_SHADE };
    return { uv: WHITE_UV, shade: null };
}

/** 頂点の色 (colors の at 番目から) が、GLB の中の草の色か */
export function isKitGrass(colors: ArrayLike<number>, at: number): boolean {
    return isKitColor(colors, at, KIT_GRASS);
}

function isKitColor(colors: ArrayLike<number>, at: number, want: Color3): boolean {
    const isSame = (value: number, wanted: number) => Math.abs(value - wanted) < 1 / 512; // 色は 1/255 刻み
    return isSame(colors[at], want.r) && isSame(colors[at + 1], want.g) && isSame(colors[at + 2], want.b);
}
