import { Mesh, type AbstractMesh, type Material, type Scene, type VertexData } from "@babylonjs/core";

/** 1 つの形に焼き込む区画の、一辺の枚数。画面に入らない区画は描かれない */
const REGION_TILES = 32;
/** 敷いたタイルと同じ高さの面が重なってちらつかないよう、少しだけ下げる */
const SINK = 0.005;

export interface TilePosition {
    x: number;
    z: number;
}

export interface DefaultGround {
    /** デフォルトのタイルをこれらの位置に並べた形を、1 つに焼き込む */
    bake: (positions: readonly TilePosition[]) => VertexData;
    material: Material;
    /** タイル 1 枚の辺の長さ (マス) */
    tileSize: number;
    /** 部屋の一辺の長さ (マス) */
    roomSize: number;
    /** 別のタイルを敷いてあって、空けておく所 */
    laid: readonly TilePosition[];
}

/**
 * 何も敷いていない所を、部屋の全面にわたって埋めるデフォルトのタイル。
 * 全部がデフォルトの区画は形が同じなので、1 つの形を使い回す。ほかのタイルがある区画だけ、別に焼き込む
 */
export class DefaultGroundLayer {
    private meshes: AbstractMesh[] = [];

    constructor(private readonly scene: Scene) {}

    set(ground: DefaultGround): void {
        this.clear();
        const { tileSize, roomSize } = ground;
        const edge = roomSize / 2 / tileSize;
        const laid = new Set(ground.laid.map(tileKey));
        let full: Mesh | null = null;
        for (let x = -edge; x < edge; x += REGION_TILES) {
            for (let z = -edge; z < edge; z += REGION_TILES) {
                const tiles = regionTiles(Math.min(REGION_TILES, edge - x), Math.min(REGION_TILES, edge - z))
                    .filter((tile) => !laid.has(tileKey({ x: x + tile.x, z: z + tile.z })));
                if (tiles.length === 0) continue;
                const isFull = tiles.length === REGION_TILES ** 2;
                const mesh: AbstractMesh = isFull && full ? full.createInstance("groundDefault") : this.createMesh(ground, tiles);
                if (isFull) full ??= mesh as Mesh;
                mesh.position.set(x * tileSize, -SINK, z * tileSize);
                mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
                mesh.freezeWorldMatrix();
                this.meshes.push(mesh);
            }
        }
    }

    clear(): void {
        for (const mesh of [...this.meshes].reverse()) mesh.dispose(); // 使い回している側を、元の形より先に消す
        this.meshes = [];
    }

    private createMesh({ bake, material }: DefaultGround, tiles: readonly TilePosition[]): Mesh {
        const mesh = new Mesh("groundDefault", this.scene);
        bake(tiles).applyToMesh(mesh);
        mesh.material = material;
        return mesh;
    }
}

function regionTiles(width: number, depth: number): TilePosition[] {
    return Array.from({ length: width * depth }, (_, i) => ({ x: Math.floor(i / depth), z: i % depth }));
}

function tileKey({ x, z }: TilePosition): string {
    return `${x},${z}`;
}
