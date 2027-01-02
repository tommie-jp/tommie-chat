/** 地面に敷くタイル 1 枚。位置も絵柄もサーバーが決める */
export interface GroundTile {
    /** 部屋の中心から数えたタイルの位置。(0, 0) は、x も z も 0〜tileSize マスの所 */
    x: number;
    z: number;
    /** ground_tiles.glb の中の名前 */
    model: string;
    /** 向き (0〜3)。1 つで、上から見て西 (x が増えるほう) の辺が北 (z が減るほう) へ回る */
    rot: number;
}

export interface TilePosition {
    x: number;
    z: number;
}

export interface GroundTiles {
    /** タイル 1 枚の辺の長さ (マス) */
    tileSize: number;
    /** 何も敷いていない所に敷き詰めるモデルの名前。null なら敷き詰めない (部屋にいないとき) */
    defaultTile: string | null;
    tiles: GroundTile[];
}

/** getGroundTiles RPC で取った、部屋の地面の全部 */
export interface GroundState {
    ground: GroundTiles;
    /** タイルの番号 → モデルの名前。後から届く差分 (GroundPatch) の番号を、名前に直すのに使う */
    models: readonly unknown[];
    /** 地面の版。サーバーが変えるたびに 1 つ進む */
    rev: number;
    /** 自分がこの部屋の地面を編集できるか (サーバーが決める) */
    canEdit: boolean;
    /** 自分がこの部屋で、元に戻せる回数 (サーバーが覚えている分) */
    undoSteps: number;
    /** 自分がこの部屋で、文章で敷く案を AI に頼めるか (サーバーが決める。機能が有効で、管理者か Google 連携済み) */
    canPlan: boolean;
}

/** 部屋の全員に届く、変わったタイルだけの知らせ (OP_GROUND_PATCH) */
export interface GroundPatch {
    worldId: number;
    /** 変えた後の版 */
    rev: number;
    /** [x, z, 番号, 向き]。番号 0 は「何も敷いていない」で、デフォルトのタイルに戻す */
    tiles: readonly (readonly [number, number, number, number])[];
}

/** 地面の編集で選ぶ種類。番号はサーバーの保存に使う (ground_edit.go の groundKind*) */
export const GROUND_KIND = { erase: 0, path: 1, river: 2 } as const;
export type GroundKindName = keyof typeof GROUND_KIND;
/** 地面を変える RPC の結果。full は、1 部屋に敷ける枚数を超えるので断られた */
export type GroundEditResult = "ok" | "full" | "failed";

/** 地面を変える RPC (敷く・四角で敷く・元に戻す) の返事 */
export interface GroundEditReply {
    result: GroundEditResult;
    /** 変わったタイルの枚数 (形の変わった隣も数える)。断られたときと、今と同じだったときは 0 */
    changed: number;
    /** この後に、元に戻せる回数。分からなければ null (断られたとき) */
    undoSteps: number | null;
}

function countOf(value: unknown): number | null {
    return Number.isInteger(value) && (value as number) >= 0 ? value as number : null;
}

/** 地面を変える RPC の応答 ({rev, changed, undo}) を確かめる。形の違う項目は、枚数を 0、回数を null にする */
export function parseGroundEditReply(data: unknown): GroundEditReply {
    const { changed, undo } = (data ?? {}) as Partial<Record<"changed" | "undo", unknown>>;
    return { result: "ok", changed: countOf(changed) ?? 0, undoSteps: countOf(undo) };
}

/** 地面を変える RPC が断られたときのエラーから、理由を決める。サーバーの文 (ground_edit.go の sendGroundChange) と合わせる */
export function groundEditFailure(error: unknown): Exclude<GroundEditResult, "ok"> {
    const message = (error as { message?: unknown } | null)?.message;
    return typeof message === "string" && message.includes("too many ground tiles") ? "full" : "failed";
}

/** 地面を変える RPC の返事で、利用者に知らせる文 (i18n のキー)。知らせることがなければ null */
export function groundEditMessage(reply: GroundEditReply, isUndo: boolean): "ground.edit_full" | "ground.edit_failed" | "ground.undo_none" | null {
    if (reply.result === "full") return "ground.edit_full";
    if (reply.result === "failed") return "ground.edit_failed";
    // 押せたのに何も戻らなかった (ほかの画面で先に戻した、サーバーが再起動した、など)
    return isUndo && reply.changed === 0 ? "ground.undo_none" : null;
}

/** 四角でまとめて変えられる枚数 (32×32 枚)。サーバー (ground_edit.go の groundFillMaxCells) と同じ数にする。超える四角は、サーバーが断る */
export const GROUND_FILL_MAX_TILES = 1024;

/** タイルの表示 */
export interface GroundTileViewLike {
    /** 今あるタイルをすべて置き換える */
    set(ground: GroundTiles): unknown;
    /** changed の位置のタイルだけが変わった。ground は変わった後の全部。変わった所だけを描き直す */
    patch(ground: GroundTiles, changed: readonly TilePosition[]): unknown;
}

const NO_TILES: GroundTiles = { tileSize: 1, defaultTile: null, tiles: [] };
/** サーバーがデフォルトを送ってこないときのタイル */
const FALLBACK_DEFAULT = "tile_grass";
/** 取得をやり直す回数と間隔 */
const LOAD_TRIES = 3;
const LOAD_RETRY_MS = 3000;
/** 読み込みを待つ間に取っておく差分の数。あふれたら、読み込みの後でもう 1 回取り直す */
const MAX_WAITING_PATCHES = 256;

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

/** getGroundTiles RPC の応答から、タイルに加えて、番号の表・版・編集できるか・元に戻せる回数・AI に頼めるかを取り出す */
export function parseGroundState(data: unknown): GroundState {
    const { models, rev, canEdit, undo, ai } = (data ?? {}) as Partial<Record<"models" | "rev" | "canEdit" | "undo" | "ai", unknown>>;
    return {
        ground: parseGroundTiles(data),
        models: Array.isArray(models) ? models : [],
        rev: Number.isSafeInteger(rev) ? rev as number : 0,
        canEdit: canEdit === true,
        undoSteps: countOf(undo) ?? 0,
        canPlan: canEdit === true && ai === true,
    };
}

/** OP_GROUND_PATCH の中身を確かめる。形が違えば null */
export function parseGroundPatch(data: unknown): GroundPatch | null {
    const { worldId, rev, tiles } = (data ?? {}) as Partial<Record<"worldId" | "rev" | "tiles", unknown>>;
    if (!Number.isInteger(worldId) || !Number.isSafeInteger(rev) || !Array.isArray(tiles)) return null;
    const isTile = (tile: unknown) => Array.isArray(tile) && tile.length === 4 && tile.every(Number.isInteger);
    if (!tiles.every(isTile)) return null;
    return { worldId: worldId as number, rev: rev as number, tiles: tiles as [number, number, number, number][] };
}

function tileKey({ x, z }: TilePosition): string {
    return `${x},${z}`;
}

/**
 * 部屋の地面に敷くタイル (草・道・川)。当たり判定のない絵柄。
 * 入室のときに全部を取り、その後は、変わったタイルだけの知らせ (GroundPatch) を当てていく
 */
export class GroundTileSystem {
    /** 敷いてある部屋 */
    private worldId: number | null = null;
    private loadSeq = 0;
    private isLoading = false;
    /** 手元の地面。読み込めるまでは null */
    private state: { tileSize: number; defaultTile: string | null; models: readonly unknown[]; rev: number; tiles: Map<string, GroundTile> } | null = null;
    /** 読み込みの間に届いた差分。読み込みが終わってから、版を比べて当てる */
    private waiting: GroundPatch[] = [];
    /** 読み込みが終わったら、もう 1 回取り直す (待たせた差分があふれたとき) */
    private needsReload = false;
    private canEditNow = false;
    private canPlanNow = false;

    constructor(
        private readonly view: GroundTileViewLike,
        /** 通信に失敗したら null を返す */
        private readonly fetchTiles: (worldId: number) => Promise<GroundState | null>,
        /** 自分が編集できるかどうかが変わったら呼ぶ */
        private readonly onCanEdit: (canEdit: boolean) => void = () => {},
        /** 地面を読み込むたびに、自分が元に戻せる回数を渡して呼ぶ (部屋を出たら 0) */
        private readonly onUndoSteps: (steps: number) => void = () => {},
        /** 文章で敷く案を AI に頼めるかどうかが変わったら呼ぶ */
        private readonly onCanPlan: (canPlan: boolean) => void = () => {},
    ) {}

    /** 今いる部屋の地面を、自分が編集できるか */
    get canEdit(): boolean {
        return this.canEditNow;
    }

    /** タイル 1 枚の辺の長さ (マス)。読み込めるまでは null */
    get tileSize(): number | null {
        return this.state?.tileSize ?? null;
    }

    /**
     * 部屋のタイルを読み込んで敷く。入室・再接続・部屋の移動のたびに呼ぶ。
     * 同じ部屋なら、敷いたタイルを消さずに取り直す (通信が切れて敷けなかった分は、ここでやり直せる)。
     * 取得できなければ (呼び出し回数の制限など)、少し待ってやり直す
     */
    async load(worldId: number): Promise<void> {
        if (worldId !== this.worldId) this.clear();
        this.worldId = worldId;
        const seq = ++this.loadSeq;
        this.isLoading = true;
        try {
            for (let i = 0; i < LOAD_TRIES; i++) {
                if (i > 0) await new Promise((resolve) => setTimeout(resolve, LOAD_RETRY_MS));
                if (seq !== this.loadSeq) return; // 待つ間に読み直したり移ったりした
                const loaded = await this.fetchTiles(worldId);
                if (seq !== this.loadSeq) return; // 取得中に読み直したり移ったりしたら、古い返事は使わない
                if (loaded) {
                    this.accept(loaded);
                    return;
                }
            }
            console.warn(`GroundTileSystem: 部屋 ${worldId} のタイルを取得できません`);
            this.waiting = []; // 古い地面には当てられないので捨てる。次の差分が届いたら、版が飛んでいるので取り直す
        } finally {
            if (seq === this.loadSeq) this.isLoading = false;
        }
    }

    /**
     * サーバーから届いた差分を当てる。版が手元の次でなければ当てず、抜けがあれば全部を取り直す。
     * 読み込みの途中に届いた分は、読み込みが終わってから当てる
     */
    applyPatch(patch: GroundPatch): void {
        if (patch.worldId !== this.worldId) return; // 出た部屋の知らせ
        if (this.isLoading) {
            if (this.waiting.length < MAX_WAITING_PATCHES) this.waiting.push(patch);
            else this.needsReload = true;
            return;
        }
        if (!this.consume(patch)) this.reload();
    }

    clear(): void {
        this.loadSeq++;
        this.isLoading = false;
        this.worldId = null;
        this.state = null;
        this.waiting = [];
        this.needsReload = false;
        this.setCanEdit(false);
        this.setCanPlan(false);
        this.onUndoSteps(0);
        this.view.set(NO_TILES);
    }

    private accept({ ground, models, rev, canEdit, undoSteps, canPlan }: GroundState): void {
        this.state = { tileSize: ground.tileSize, defaultTile: ground.defaultTile, models, rev, tiles: new Map(ground.tiles.map((tile) => [tileKey(tile), tile])) };
        this.setCanEdit(canEdit);
        this.setCanPlan(canPlan);
        this.onUndoSteps(undoSteps);
        this.view.set(ground);
        const waiting = this.waiting.sort((a, b) => a.rev - b.rev);
        const isBehind = this.needsReload || !waiting.every((patch) => this.consume(patch));
        this.waiting = [];
        this.needsReload = false;
        // この読み込みが終わってから取り直す (終わる前に始めると、差分をまた待たせることになる)
        if (isBehind) queueMicrotask(() => this.reload());
    }

    /** 差分を当てる。抜けがあって当てられなければ false (取り直しが要る) */
    private consume(patch: GroundPatch): boolean {
        const state = this.state;
        if (!state) return false;
        if (patch.rev <= state.rev) return true; // 取り直した地面に、もう入っている
        if (patch.rev !== state.rev + 1) return false;
        const changed: GroundTile[] = [];
        for (const [x, z, number, rot] of patch.tiles) {
            if (number === 0) {
                changed.push({ x, z, model: "", rot: 0 });
                continue;
            }
            const model = state.models[number];
            if (typeof model !== "string" || model === "" || rot < 0 || rot > 3) return false; // 知らない番号。サーバーが新しくなったかもしれない
            changed.push({ x, z, model, rot });
        }
        for (const tile of changed) {
            if (tile.model === "") state.tiles.delete(tileKey(tile));
            else state.tiles.set(tileKey(tile), tile);
        }
        state.rev = patch.rev;
        this.view.patch({ tileSize: state.tileSize, defaultTile: state.defaultTile, tiles: [...state.tiles.values()] }, changed.map(({ x, z }) => ({ x, z })));
        return true;
    }

    private reload(): void {
        if (this.worldId === null || this.isLoading) return;
        this.load(this.worldId).catch((e) => console.warn("GroundTileSystem: 取り直せません:", e));
    }

    private setCanEdit(canEdit: boolean): void {
        if (canEdit === this.canEditNow) return;
        this.canEditNow = canEdit;
        this.onCanEdit(canEdit);
    }

    private setCanPlan(canPlan: boolean): void {
        if (canPlan === this.canPlanNow) return;
        this.canPlanNow = canPlan;
        this.onCanPlan(canPlan);
    }
}
