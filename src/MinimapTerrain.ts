import type { GroundTiles, TilePosition } from "./GroundTiles";
import type { SceneryItem } from "./ScenerySystem";
import { packHex, packRgb, parseHexColor, spriteReach, stampSprite, type MapWindow, type TopSprite } from "./TopView";
import { CHUNK_SIZE } from "./WorldConstants";

/** 描き直す区画の一辺 (マス)。チャンク (16 マス) とタイル (4 マス) の境目にそろう */
export const MAP_REGION = 64;
/** 何も敷いていない地面の色 */
export const MAP_GRASS_COLOR = "#4a7a3a";
/** 同じ色を 0xrrggbb で */
export const MAP_GRASS_RGB = parseHexColor(MAP_GRASS_COLOR);
const GRASS = packHex(MAP_GRASS_RGB);
/** 部屋全体を見渡すときに使う、縮めた絵の 1 画素にまとめるマスの数 (一辺) */
export const MAP_OVERVIEW_STEP = 4;
/** チャンクの 1 マスのバイト数 (ブロックの番号 2、RGBA 4) */
const CELL_BYTES = 6;
/** 1 マスより小さい飾り (花、きのこ、コインなど) は描かない。地図では 1 画素に満たない */
const MIN_ITEM_CELLS = 1;

/** 地図に描く絵の出どころ。読み込みが終わった物から使える */
export interface TerrainSprites {
    /** 地面のタイルを、向き rot で敷いたときの絵。北を上にした一辺 tileSize 画素で、0 の画素は草のまま。まだ読み込んでいなければ undefined */
    tile(model: string, rot: number, tileSize: number): Uint32Array | undefined;
    /** 飾りの絵。まだ読み込んでいないか、絵にできない物なら undefined */
    item(item: SceneryItem): TopSprite | undefined;
    /** 一辺 tileSize マスのタイルの絵を読み込み始める */
    requestTiles(tileSize: number): void;
    /** これらの種類の飾りの絵を読み込み始める */
    request(kinds: ReadonlySet<string>): void;
}

/** 地図の上の四角。部屋の北西の角から、右へ u、下へ v (マス) */
export interface MapRect {
    u0: number;
    v0: number;
    u1: number;
    v1: number;
}

/** 草の色からの遠さ。色ごとの差を足す */
function farFromGrass(pixel: number): number {
    return Math.abs((pixel & 0xff) - (GRASS & 0xff)) + Math.abs(((pixel >> 8) & 0xff) - ((GRASS >> 8) & 0xff)) + Math.abs(((pixel >> 16) & 0xff) - ((GRASS >> 16) & 0xff));
}

/**
 * 区画の絵 (一辺 MAP_REGION 画素) を、縦横 1/MAP_OVERVIEW_STEP に縮めて out に入れる。
 * まとめるマスのうち、草の色からいちばん遠い色を残す。平均すると、1 マスだけのブロックや細い道が、草に溶けて見えなくなる
 */
export function shrinkRegion(pixels: Uint32Array, out: Uint32Array): void {
    const side = MAP_REGION / MAP_OVERVIEW_STEP;
    for (let at = 0; at < side * side; at++) {
        const first = Math.floor(at / side) * MAP_OVERVIEW_STEP * MAP_REGION + (at % side) * MAP_OVERVIEW_STEP;
        let [best, far] = [GRASS, 0];
        for (let j = 0; j < MAP_OVERVIEW_STEP; j++) {
            for (let i = 0; i < MAP_OVERVIEW_STEP; i++) {
                const pixel = pixels[first + j * MAP_REGION + i];
                if (pixel === GRASS) continue;
                const distance = farFromGrass(pixel);
                if (distance > far) [best, far] = [pixel, distance];
            }
        }
        out[at] = best;
    }
}

/** タイルの絵 (一辺 size 画素) を、左上を (left, top) にして写す。区画からはみ出す分と、草のままの画素は写さない */
function copyTile({ pixels, width, height }: MapWindow, picture: Uint32Array, size: number, left: number, top: number): void {
    for (let j = Math.max(0, -top); j < size && top + j < height; j++) {
        for (let i = Math.max(0, -left); i < size && left + i < width; i++) {
            const pixel = picture[j * size + i];
            if (pixel !== 0) pixels[(top + j) * width + left + i] = pixel;
        }
    }
}

/**
 * ミニマップに描く地形 (地面のタイル・ブロック・飾り)。部屋を区画に分け、変わった区画だけを描き直せるようにする。
 * 持つのは、タイルの番号の表 (1 枚 2 バイト) と、区画ごとの飾りの一覧だけ。絵は、描く側が 1 枚の画像に持つ
 */
export class MinimapTerrain {
    /** 今の表を作ったときの、部屋の一辺 (マス)。部屋を移ると変わる */
    private worldSize = 0;
    /** 部屋の一辺の区画の数 */
    private side = 0;
    /** 区画ごとの、描き直しが要るかどうか */
    private dirty = new Uint8Array(0);
    private dirtyCount = 0;
    private ground: GroundTiles | null = null;
    /** タイルの位置 → モデルの番号 × 4 + 向き。0 は何も敷いていない所。敷いたタイルがなければ null */
    private grid: Uint16Array | null = null;
    private isGridStale = false;
    /** grid の番号 → モデルの名前。0 番は使わない */
    private models: string[] = [""];
    private scenery: readonly SceneryItem[] = [];
    /** 区画 → そこに掛かる飾り。作り直しが要るときは null */
    private sceneryIndex: Map<number, SceneryItem[]> | null = null;

    constructor(
        private readonly getWorldSize: () => number,
        /** チャンクのマスの並び (1 マス 6 バイト)。読み込んでいないチャンクは undefined */
        private readonly getChunkCells: (cx: number, cz: number) => Uint8Array | undefined,
        private readonly sprites: TerrainSprites,
    ) {}

    /** 地面のタイルをすべて置き換える */
    setGround(ground: GroundTiles): void {
        this.ground = ground;
        this.isGridStale = true;
        if (ground.tiles.length > 0) this.sprites.requestTiles(ground.tileSize);
        this.invalidateAll();
    }

    /** changed の位置のタイルだけが変わった。ground は変わった後の全部 */
    patchGround(ground: GroundTiles, changed: readonly TilePosition[]): void {
        const isSameSize = this.ground?.tileSize === ground.tileSize;
        // 絵は、初めてタイルが敷かれたときにだけ頼む。変わるたびに頼むと、絵を読めないときに、敷くたびに読み込みをやり直す
        const isFirstTile = ground.tiles.length > 0 && (!isSameSize || this.ground?.tiles.length === 0);
        this.ground = ground;
        this.isGridStale = true;
        if (isFirstTile) this.sprites.requestTiles(ground.tileSize);
        if (!isSameSize) {
            this.invalidateAll();
            return;
        }
        const size = ground.tileSize;
        const half = this.worldSize / 2;
        for (const { x, z } of changed) this.invalidateRect({ u0: half - (x + 1) * size, v0: z * size + half, u1: half - x * size, v1: (z + 1) * size + half });
    }

    /** 飾りをすべて置き換える */
    setScenery(items: readonly SceneryItem[]): void {
        this.scenery = items;
        if (items.length > 0) this.sprites.request(new Set(items.map((item) => item.kind)));
        this.invalidateSprites();
    }

    /** 絵の読み込みが終わった。タイルも飾りも描き直す */
    invalidateSprites(): void {
        this.sceneryIndex = null;
        this.invalidateAll();
    }

    /** チャンクのブロックが変わった */
    invalidateChunk(cx: number, cz: number): void {
        const u0 = this.worldSize - (cx + 1) * CHUNK_SIZE;
        this.invalidateRect({ u0, v0: cz * CHUNK_SIZE, u1: u0 + CHUNK_SIZE, v1: (cz + 1) * CHUNK_SIZE });
    }

    invalidateAll(): void {
        this.dirty.fill(1);
        this.dirtyCount = this.dirty.length;
    }

    /** 部屋の一辺 (マス)。部屋の広さが変わっていたら、表を作り直す */
    layout(): number {
        const size = this.getWorldSize();
        if (size === this.worldSize) return size;
        this.worldSize = size;
        this.side = Math.ceil(size / MAP_REGION);
        this.dirty = new Uint8Array(this.side * this.side);
        this.isGridStale = true;
        this.sceneryIndex = null;
        this.invalidateAll();
        return size;
    }

    /** 描き直しの要る区画を 1 つ取り出す。within があれば、それに掛かる区画だけから選ぶ。なければ -1 */
    takeDirty(within?: MapRect): number {
        this.layout();
        if (this.dirtyCount === 0) return -1;
        const region = within ? this.findDirtyIn(within) : this.dirty.indexOf(1);
        if (region < 0) return -1;
        this.dirty[region] = 0;
        this.dirtyCount--;
        return region;
    }

    /** 区画の左上の画素の位置 */
    originOf(region: number): [u: number, v: number] {
        return [(region % this.side) * MAP_REGION, Math.floor(region / this.side) * MAP_REGION];
    }

    /** 区画を out (一辺 MAP_REGION 画素) に描く。下から、草・タイル・ブロック・飾りの順 */
    paintRegion(region: number, out: Uint32Array): void {
        this.layout();
        const [u0, v0] = this.originOf(region);
        const window: MapWindow = { pixels: out, width: MAP_REGION, height: MAP_REGION, u0, v0, half: this.worldSize / 2 };
        out.fill(GRASS);
        this.paintTiles(window);
        this.paintBlocks(window);
        this.paintScenery(region, window);
    }

    /** from〜to (マス) に掛かる区画の、最初と最後の番号 (一方の向き)。部屋の外は切り落とす */
    private regionSpan(from: number, to: number): [first: number, last: number] {
        return [Math.max(0, Math.floor(from / MAP_REGION)), Math.min(this.side - 1, Math.ceil(to / MAP_REGION) - 1)];
    }

    private invalidateRect({ u0, v0, u1, v1 }: MapRect): void {
        const [fromU, toU] = this.regionSpan(u0, u1);
        const [fromV, toV] = this.regionSpan(v0, v1);
        for (let v = fromV; v <= toV; v++) {
            for (let u = fromU; u <= toU; u++) {
                const region = v * this.side + u;
                if (this.dirty[region]) continue;
                this.dirty[region] = 1;
                this.dirtyCount++;
            }
        }
    }

    private findDirtyIn({ u0, v0, u1, v1 }: MapRect): number {
        const [fromU, toU] = this.regionSpan(u0, u1);
        const [fromV, toV] = this.regionSpan(v0, v1);
        for (let v = fromV; v <= toV; v++) {
            for (let u = fromU; u <= toU; u++) {
                if (this.dirty[v * this.side + u]) return v * this.side + u;
            }
        }
        return -1;
    }

    /** タイルの番号の表を、今の地面から作り直す */
    private rebuildGrid(): void {
        this.isGridStale = false;
        const ground = this.ground;
        if (!ground || ground.tiles.length === 0 || this.worldSize === 0) {
            this.grid = null;
            return;
        }
        const perSide = Math.ceil(this.worldSize / ground.tileSize);
        const edge = perSide / 2;
        if (this.grid?.length === perSide * perSide) this.grid.fill(0);
        else this.grid = new Uint16Array(perSide * perSide);
        const numbers = new Map(this.models.map((model, number) => [model, number]));
        for (const { x, z, model, rot } of ground.tiles) {
            const [column, row] = [x + edge, z + edge];
            if (column < 0 || column >= perSide || row < 0 || row >= perSide) continue; // 部屋の外
            let number = numbers.get(model);
            if (number === undefined) {
                number = this.models.push(model) - 1;
                numbers.set(model, number);
            }
            this.grid[row * perSide + column] = number * 4 + (rot & 3);
        }
    }

    private paintTiles(window: MapWindow): void {
        const { width, height, u0, v0, half } = window;
        if (this.isGridStale) this.rebuildGrid();
        const ground = this.ground;
        if (!this.grid || !ground) return;
        const size = ground.tileSize;
        const perSide = Math.ceil(this.worldSize / size);
        const edge = perSide / 2;
        const clamp = (value: number) => Math.max(0, Math.min(perSide, value));
        // 右へ行くほど x は小さいので、列は右から数える
        const [fromColumn, toColumn] = [clamp(Math.floor((half - u0 - width) / size + edge)), clamp(Math.ceil((half - u0) / size + edge))];
        const [fromRow, toRow] = [clamp(Math.floor((v0 - half) / size + edge)), clamp(Math.ceil((v0 + height - half) / size + edge))];
        for (let row = fromRow; row < toRow; row++) {
            for (let column = fromColumn; column < toColumn; column++) {
                const code = this.grid[row * perSide + column];
                if (code === 0) continue;
                const picture = this.sprites.tile(this.models[code >> 2], code & 3, size);
                if (!picture) continue;
                // タイルの左上 (北西の角) の画素
                copyTile(window, picture, size, half - (column - edge + 1) * size - u0, (row - edge) * size + half - v0);
            }
        }
    }

    private paintBlocks(window: MapWindow): void {
        const { width, height, u0, v0 } = window;
        const count = Math.ceil(this.worldSize / CHUNK_SIZE);
        const clamp = (value: number) => Math.max(0, Math.min(count, value));
        const [fromCx, toCx] = [clamp(Math.floor((this.worldSize - u0 - width) / CHUNK_SIZE)), clamp(Math.ceil((this.worldSize - u0) / CHUNK_SIZE))];
        const [fromCz, toCz] = [clamp(Math.floor(v0 / CHUNK_SIZE)), clamp(Math.ceil((v0 + height) / CHUNK_SIZE))];
        for (let cx = fromCx; cx < toCx; cx++) {
            for (let cz = fromCz; cz < toCz; cz++) {
                const cells = this.getChunkCells(cx, cz);
                if (cells) this.paintChunk(window, cells, cx, cz);
            }
        }
    }

    private paintChunk({ pixels, width, height, u0, v0 }: MapWindow, cells: Uint8Array, cx: number, cz: number): void {
        for (let lx = 0; lx < CHUNK_SIZE; lx++) {
            const u = this.worldSize - 1 - (cx * CHUNK_SIZE + lx) - u0;
            if (u < 0 || u >= width) continue;
            for (let lz = 0; lz < CHUNK_SIZE; lz++) {
                const at = (lx * CHUNK_SIZE + lz) * CELL_BYTES;
                if ((cells[at] | cells[at + 1]) === 0) continue; // ブロックがない
                const v = cz * CHUNK_SIZE + lz - v0;
                if (v >= 0 && v < height) pixels[v * width + u] = packRgb(cells[at + 2], cells[at + 3], cells[at + 4]);
            }
        }
    }

    private paintScenery(region: number, window: MapWindow): void {
        this.sceneryIndex ??= this.indexScenery();
        for (const item of this.sceneryIndex.get(region) ?? []) {
            const sprite = this.sprites.item(item);
            if (sprite) stampSprite(window, sprite, item.x, item.z, item.rot, item.scale, parseHexColor(item.color));
        }
    }

    /** 飾りを、絵の掛かる区画ごとに分ける。絵をまだ読み込んでいない物と、小さすぎる物は入れない */
    private indexScenery(): Map<number, SceneryItem[]> {
        const index = new Map<number, SceneryItem[]>();
        const half = this.worldSize / 2;
        const last = this.side - 1;
        for (const item of this.scenery) {
            const sprite = this.sprites.item(item);
            if (!sprite || sprite.size * item.scale < MIN_ITEM_CELLS) continue;
            const reach = spriteReach(sprite, item.scale);
            const [u, v] = [half - item.x, item.z + half];
            const [fromU, toU] = [Math.max(0, Math.floor((u - reach) / MAP_REGION)), Math.min(last, Math.floor((u + reach) / MAP_REGION))];
            const [fromV, toV] = [Math.max(0, Math.floor((v - reach) / MAP_REGION)), Math.min(last, Math.floor((v + reach) / MAP_REGION))];
            for (let rv = fromV; rv <= toV; rv++) {
                for (let ru = fromU; ru <= toU; ru++) {
                    const region = rv * this.side + ru;
                    const items = index.get(region);
                    if (items) items.push(item);
                    else index.set(region, [item]);
                }
            }
        }
        return index;
    }
}
