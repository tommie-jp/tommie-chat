import { Mesh, type AbstractMesh, type Material, type Scene, type VertexData } from "@babylonjs/core";
import type { TilePosition } from "./GroundTiles";

export type { TilePosition };

/** 1 つの形に焼き込む区画の、一辺の枚数。画面に入らない区画は描かれない。サーバーが地面を保存する区画 (ground_store.go の groundRegionTiles) と同じ */
const REGION_TILES = 32;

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
 * 全部がデフォルトの区画は形が同じなので、1 つの形 (source) の複製にする。ほかのタイルがある区画だけ、別に焼き込む。
 * タイルが変わったときは、その区画だけを作り直す (patch)
 */
export class DefaultGroundLayer {
    /** 区画の角の位置 → その区画のメッシュ */
    private regions = new Map<string, AbstractMesh>();
    /**
     * 全部がデフォルトの区画の、複製の元になる形。これ自体は描かず、どの区画にも置かない。
     * 区画のメッシュを元にすると、その区画に別のタイルを敷いたときに、ほかの区画の複製ごと消すことになる
     */
    private source: Mesh | null = null;
    private ground: Omit<DefaultGround, "laid"> | null = null;

    constructor(private readonly scene: Scene) {}

    set(ground: DefaultGround): void {
        this.clear();
        this.ground = ground;
        const edge = ground.roomSize / 2 / ground.tileSize;
        const laid = new Set(ground.laid.map(tileKey));
        for (let x = -edge; x < edge; x += REGION_TILES) {
            for (let z = -edge; z < edge; z += REGION_TILES) this.fill(x, z, laid);
        }
    }

    /** changed の位置のタイルが変わったときに、その区画だけを作り直す。laid は、変わった後に別のタイルを敷いてある所の全部 */
    patch(laid: readonly TilePosition[], changed: readonly TilePosition[]): void {
        if (!this.ground) return;
        const edge = this.ground.roomSize / 2 / this.ground.tileSize;
        const laidKeys = new Set(laid.map(tileKey));
        const done = new Set<string>();
        for (const { x, z } of changed) {
            if (x < -edge || x >= edge || z < -edge || z >= edge) continue; // 部屋の外
            const corner = { x: regionCorner(x, edge), z: regionCorner(z, edge) };
            const key = tileKey(corner);
            if (done.has(key)) continue;
            done.add(key);
            this.regions.get(key)?.dispose();
            this.regions.delete(key);
            this.fill(corner.x, corner.z, laidKeys);
        }
    }

    clear(): void {
        for (const mesh of this.regions.values()) mesh.dispose(); // 複製を、元の形より先に消す
        this.regions.clear();
        this.source?.dispose();
        this.source = null;
        this.ground = null;
    }

    /** 角が (x, z) の区画を、laid の所を空けて埋める */
    private fill(x: number, z: number, laid: ReadonlySet<string>): void {
        if (!this.ground) return;
        const { tileSize, roomSize } = this.ground;
        const edge = roomSize / 2 / tileSize;
        const tiles = regionTiles(Math.min(REGION_TILES, edge - x), Math.min(REGION_TILES, edge - z))
            .filter((tile) => !laid.has(tileKey({ x: x + tile.x, z: z + tile.z })));
        if (tiles.length === 0) return;
        const mesh: AbstractMesh = tiles.length === REGION_TILES ** 2 ? this.getSource().createInstance("groundDefault") : this.createMesh("groundDefault", tiles);
        mesh.position.set(x * tileSize, 0, z * tileSize); // 敷いたタイルの所は空けてあるので、同じ高さでも重ならない
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        mesh.freezeWorldMatrix();
        this.regions.set(tileKey({ x, z }), mesh);
    }

    private getSource(): Mesh {
        if (!this.source) {
            this.source = this.createMesh("groundDefaultSource", regionTiles(REGION_TILES, REGION_TILES));
            this.source.isVisible = false; // 複製は、元が見えなくても描かれる
            this.source.isPickable = false;
        }
        return this.source;
    }

    private createMesh(name: string, tiles: readonly TilePosition[]): Mesh {
        const mesh = new Mesh(name, this.scene);
        this.ground!.bake(tiles).applyToMesh(mesh);
        mesh.material = this.ground!.material;
        return mesh;
    }
}

/** 部屋の端から数えて、位置 at のタイルが入る区画の角 */
function regionCorner(at: number, edge: number): number {
    return -edge + Math.floor((at + edge) / REGION_TILES) * REGION_TILES;
}

function regionTiles(width: number, depth: number): TilePosition[] {
    return Array.from({ length: width * depth }, (_, i) => ({ x: Math.floor(i / depth), z: i % depth }));
}

function tileKey({ x, z }: TilePosition): string {
    return `${x},${z}`;
}
