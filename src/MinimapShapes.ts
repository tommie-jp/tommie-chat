import { pictureKey, type AtlasPictures } from "./AtlasPictures";
import { MAP_GRASS_RGB, type TerrainSprites } from "./MinimapTerrain";
import type { SceneryItem } from "./ScenerySystem";
import { packRgb, rasterizeTopView, splitRgb, stampSprite, TOP_PAINT, type TopShape, type TopSprite } from "./TopView";

/** まとめた GLB の中の、部品 1 つの形 (KitShapes の KitShape のうち、絵にするのに使う分) */
export type KitTopShape = Pick<TopShape, "positions" | "indices" | "colors">;

export interface MinimapShapeSources {
    /** まとめた GLB を読む。部品の名前ごとの形を返す (KitShapes の loadKitShapes) */
    loadKit: (url: string) => Promise<ReadonlyMap<string, KitTopShape>>;
    /** 飾りの種類 → その種類のモデルが入った、まとめた GLB */
    kitUrls: Readonly<Record<string, string>>;
    /** 地面のタイルの GLB */
    tilesUrl: string;
    /** 道のタイルに貼る絵から、一辺 cells マスのタイルの道の形を読む。絵を貼らずに GLB の形のまま敷くなら null */
    loadPictures: ((cells: number) => Promise<AtlasPictures>) | null;
    /** 飾りの種類 → 1 種類だけのモデルの形を読む。絵にできなければ null を返す */
    models: Readonly<Record<string, () => Promise<TopShape | null>>>;
    /** タイルの頂点の色 (colors の at 番目から) が、草か。草の所は塗らず、下の地面を見せる */
    isGrass: (colors: ArrayLike<number>, at: number) => boolean;
    /** 木の頂点の色が、葉か。葉は、置いた木の色で塗る */
    isLeaf: (colors: ArrayLike<number>, at: number) => boolean;
    /** 読み込みが 1 つ終わるたびに呼ぶ */
    onLoaded: () => void;
}

/** 葉の色を 1 本ずつ変える種類 */
const TREE_KIND = "tree";
/** タイルの形の範囲。まん中が原点で、一辺が 1 */
const TILE_BOUNDS = { minX: -0.5, maxX: 0.5, minZ: -0.5, maxZ: 0.5 };
/** タイルの形を絵にするとき、地図の 1 マスを縦横にこの数で割って色を調べ、平均する。岸の線がマスの境目に来ても、片側に寄らない */
const TILE_SAMPLES = 4;
/** タイルの向き 1 つ分の角度 */
const QUARTER_TURN = Math.PI / 2;
const GRASS = splitRgb(MAP_GRASS_RGB);

/** 頂点ごとの塗り方を付ける。paintOf には、その頂点の色が colors の何番目から始まるかを渡す */
function withPaints(shape: KitTopShape, paintOf: (at: number) => number): TopShape {
    return { ...shape, paints: Uint8Array.from({ length: shape.positions.length / 3 }, (_, vertex) => paintOf(vertex * 4)) };
}

/**
 * ミニマップに描く、タイルと飾りの絵。3D の表示と同じ GLB から作る (読み込みは 3D と共有するので、通信は増えない)。
 * 絵は、使う物だけを、初めて描くときに作って取っておく
 */
export class MinimapShapes implements TerrainSprites {
    /** 読み込めた、まとめた GLB。url → 部品の形 */
    private readonly kits = new Map<string, ReadonlyMap<string, KitTopShape>>();
    /** 読み込めた、1 種類だけのモデルの絵。絵にできない種類は null */
    private readonly models = new Map<string, TopSprite | null>();
    /** 作った絵。知らないモデルは null */
    private readonly sprites = new Map<string, TopSprite | null>();
    /** 作ったタイルの絵。知らないモデルは null。読み込みが終わるたびに作り直す */
    private readonly tiles = new Map<string, Uint32Array | null>();
    /** タイルの一辺 (マス) → 読み取った道の形。読めなかったら null。読み込む前は入っていない */
    private readonly pictures = new Map<number, AtlasPictures | null>();
    /** 読み込み始めた物 (url と、models の種類) */
    private readonly started = new Set<string>();

    constructor(private readonly sources: MinimapShapeSources) {}

    requestTiles(cells: number): void {
        this.loadKit(this.sources.tilesUrl);
        const { loadPictures } = this.sources;
        if (!loadPictures || this.pictures.get(cells)) return;
        this.load(`pictures/${cells}`, async () => {
            try {
                this.pictures.set(cells, await loadPictures(cells));
            } catch (e) {
                // 3D の地面も、絵を貼らずに GLB の形で敷く。前にも読めなかったのなら、描き直すことはない
                const isFirstFailure = this.pictures.get(cells) === undefined;
                this.pictures.set(cells, null);
                if (isFirstFailure) this.finishLoad();
                throw e;
            }
        });
    }

    request(kinds: ReadonlySet<string>): void {
        for (const kind of kinds) {
            const url = this.sources.kitUrls[kind];
            if (url !== undefined) this.loadKit(url);
            else if (kind in this.sources.models) this.loadModel(kind);
        }
    }

    tile(model: string, rot: number, cells: number): Uint32Array | undefined {
        const shapes = this.kits.get(this.sources.tilesUrl);
        const atlas = this.sources.loadPictures ? this.pictures.get(cells) : null;
        if (!shapes || atlas === undefined) return undefined; // 形と絵の両方がそろってから描く。片方だけで描くと、道の太さが後で変わる
        const key = `${cells}/${model}/${rot}`;
        let picture = this.tiles.get(key);
        if (picture === undefined) {
            picture = this.createTile(shapes.get(model), atlas, model, rot, cells);
            this.tiles.set(key, picture);
        }
        return picture ?? undefined;
    }

    /** 絵を貼る道は貼る絵の形から、ほかは GLB の形から作る。知らないモデルは null */
    private createTile(shape: KitTopShape | undefined, atlas: AtlasPictures | null, model: string, rot: number, cells: number): Uint32Array | null {
        const ratios = atlas?.coverage.get(pictureKey(model, rot));
        if (atlas && ratios) return this.paintPath(ratios, atlas.dirt);
        return shape ? this.paintTileShape(shape, rot, cells) : null;
    }

    /** 絵を貼る道。マスごとに、道が占める割合だけ、草の色に道の色を混ぜる */
    private paintPath(ratios: Float32Array, dirt: number): Uint32Array {
        const [r, g, b] = splitRgb(dirt);
        const mix = (from: number, to: number, ratio: number) => Math.round(from + (to - from) * ratio);
        return Uint32Array.from(ratios, (ratio) => ratio <= 0 ? 0 : packRgb(mix(GRASS[0], r, ratio), mix(GRASS[1], g, ratio), mix(GRASS[2], b, ratio)));
    }

    /** 絵を貼らないタイル (川など)。GLB の形を上から見て、草でない所を GLB の色で塗る */
    private paintTileShape(shape: KitTopShape, rot: number, cells: number): Uint32Array {
        const { isGrass } = this.sources;
        const fine = cells * TILE_SAMPLES;
        const grassless = withPaints(shape, (at) => isGrass(shape.colors, at) ? TOP_PAINT.hole : TOP_PAINT.plain);
        // 地面は平らなので、高さで明るさを変えない
        const sprite = rasterizeTopView(grassless, { cells: fine, bounds: TILE_BOUNDS, relief: 0 });
        // 向きを付けて、北を上にした絵に写す。絵のまん中を原点に置き、一辺を fine マスに広げる
        const turned = new Uint32Array(fine * fine);
        stampSprite({ pixels: turned, width: fine, height: fine, u0: 0, v0: 0, half: fine / 2 }, sprite, 0, 0, rot * QUARTER_TURN, fine);
        const picture = new Uint32Array(cells * cells);
        const count = TILE_SAMPLES * TILE_SAMPLES;
        for (let at = 0; at < picture.length; at++) {
            const [left, top] = [(at % cells) * TILE_SAMPLES, Math.floor(at / cells) * TILE_SAMPLES];
            const sum = [0, 0, 0];
            let painted = 0;
            for (let j = 0; j < TILE_SAMPLES; j++) {
                for (let i = 0; i < TILE_SAMPLES; i++) {
                    const pixel = turned[(top + j) * fine + left + i];
                    if (pixel !== 0) painted++;
                    for (let k = 0; k < 3; k++) sum[k] += pixel === 0 ? GRASS[k] : (pixel >> (k * 8)) & 0xff;
                }
            }
            if (painted > 0) picture[at] = packRgb(Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count));
        }
        return picture;
    }

    item({ kind, model = "" }: SceneryItem): TopSprite | undefined {
        const url = this.sources.kitUrls[kind];
        if (url === undefined) return this.models.get(kind) ?? undefined;
        const kit = this.kits.get(url);
        if (!kit) return undefined;
        return this.cached(`${kind}/${model}`, () => {
            const shape = kit.get(model);
            if (!shape) return null;
            const { isLeaf } = this.sources;
            // 木は葉だけを置いた木の色で塗り、幹は元の色のままにする。ほかは、全体に置いた物の色を掛ける (NatureKitView の mergeItems と同じ)
            const paintOf = kind === TREE_KIND
                ? (at: number) => isLeaf(shape.colors, at) ? TOP_PAINT.recolored : TOP_PAINT.plain
                : () => TOP_PAINT.tinted;
            return rasterizeTopView(withPaints(shape, paintOf));
        });
    }

    private cached(key: string, create: () => TopSprite | null): TopSprite | undefined {
        let sprite = this.sprites.get(key);
        if (sprite === undefined) {
            sprite = create();
            this.sprites.set(key, sprite);
        }
        return sprite ?? undefined;
    }

    private loadKit(url: string): void {
        this.load(url, async () => {
            this.kits.set(url, await this.sources.loadKit(url));
        });
    }

    private loadModel(kind: string): void {
        this.load(kind, async () => {
            const shape = await this.sources.models[kind]();
            this.models.set(kind, shape && rasterizeTopView(shape));
        });
    }

    private finishLoad(): void {
        this.tiles.clear(); // 形か絵がそろったので、タイルの絵を作り直す
        this.sources.onLoaded();
    }

    /** 1 回だけ読み込む。失敗したら、次に頼まれたときにやり直す */
    private load(key: string, run: () => Promise<void>): void {
        if (this.started.has(key)) return;
        this.started.add(key);
        run().then(() => this.finishLoad(), (e: unknown) => {
            console.warn(`MinimapShapes: ${key} を読み込めないため、ミニマップに描きません:`, e);
            this.started.delete(key);
        });
    }
}
