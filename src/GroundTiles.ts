/** 地面に敷くタイル 1 枚。位置も絵柄もサーバーが決める */
export interface GroundTile {
    /** 部屋の中心から数えたタイルの位置。(0, 0) は、x も z も 0〜tileSize マスの所 */
    x: number;
    z: number;
    /** ground_tiles.glb の中の名前 */
    model: string;
    /** 向き (0〜3)。1 つで、上から見て東 (x が増えるほう) の辺が北 (z が減るほう) へ回る */
    rot: number;
}

export interface GroundTiles {
    /** タイル 1 枚の辺の長さ (マス) */
    tileSize: number;
    /** 何も敷いていない所に敷き詰めるモデルの名前。null なら敷き詰めない (部屋にいないとき) */
    defaultTile: string | null;
    tiles: GroundTile[];
}

/** タイルの表示。set は今あるタイルをすべて置き換える */
export interface GroundTileViewLike {
    set(ground: GroundTiles): unknown;
}

const NO_TILES: GroundTiles = { tileSize: 1, defaultTile: null, tiles: [] };
/** サーバーがデフォルトを送ってこないときのタイル */
const FALLBACK_DEFAULT = "tile_grass";
/** 取得をやり直す回数と間隔 */
const LOAD_TRIES = 3;
const LOAD_RETRY_MS = 3000;

function parseTile(data: unknown, models: readonly unknown[]): GroundTile | null {
    if (!Array.isArray(data) || data.length !== 4 || !data.every(Number.isInteger)) return null;
    const [x, z, number, rot] = data as number[];
    const model = models[number];
    if (typeof model !== "string" || model === "" || rot < 0 || rot > 3) return null; // 0 番は「何も敷いていない」
    return { x, z, model, rot };
}

function parseDefault(number: unknown, models: readonly unknown[]): string {
    const model = Number.isInteger(number) ? models[number as number] : undefined;
    if (typeof model === "string" && model !== "") return model;
    console.warn("parseGroundTiles: デフォルトのタイルが分からないため、草にします:", number);
    return FALLBACK_DEFAULT;
}

/** getGroundTiles RPC の応答 ({tileSize, models, default, tiles: [[x, z, 番号, 向き], ...]}) からタイルを取り出す。形が違う物は除く */
export function parseGroundTiles(data: unknown): GroundTiles {
    const { tileSize, models, default: defaultNumber, tiles } = (data ?? {}) as Partial<Record<"tileSize" | "models" | "default" | "tiles", unknown>>;
    if (!Number.isInteger(tileSize) || (tileSize as number) <= 0 || !Array.isArray(models) || !Array.isArray(tiles)) return NO_TILES;
    return {
        tileSize: tileSize as number,
        defaultTile: parseDefault(defaultNumber, models),
        tiles: tiles.map((tile) => parseTile(tile, models)).filter((tile) => tile !== null),
    };
}

/** 部屋の地面に敷くタイル (草・道・川)。当たり判定のない絵柄で、部屋にいる間は変わらない */
export class GroundTileSystem {
    /** 敷いてある部屋 */
    private worldId: number | null = null;
    private loadSeq = 0;

    constructor(
        private readonly view: GroundTileViewLike,
        /** 通信に失敗したら null を返す */
        private readonly fetchTiles: (worldId: number) => Promise<GroundTiles | null>,
    ) {}

    /**
     * 部屋のタイルを読み込んで敷く。入室・再接続・部屋の移動のたびに呼ぶ。
     * 同じ部屋なら、敷いたタイルを消さずに取り直す (通信が切れて敷けなかった分は、ここでやり直せる)。
     * 取得できなければ (呼び出し回数の制限など)、少し待ってやり直す
     */
    async load(worldId: number): Promise<void> {
        if (worldId !== this.worldId) this.clear();
        this.worldId = worldId;
        const seq = ++this.loadSeq;
        for (let i = 0; i < LOAD_TRIES; i++) {
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, LOAD_RETRY_MS));
            if (seq !== this.loadSeq) return; // 待つ間に読み直したり移ったりした
            const ground = await this.fetchTiles(worldId);
            if (seq !== this.loadSeq) return; // 取得中に読み直したり移ったりしたら、古い返事は使わない
            if (ground) {
                this.view.set(ground);
                return;
            }
        }
        console.warn(`GroundTileSystem: 部屋 ${worldId} のタイルを取得できません`);
    }

    clear(): void {
        this.loadSeq++;
        this.worldId = null;
        this.view.set(NO_TILES);
    }
}
