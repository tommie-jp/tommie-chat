/** サーバーが置く宝物 (nakama/go_src/treasure.go) */
export interface Treasure {
    id: string;
    x: number;
    z: number;
    /** 次に取れるまでの時間 (ms)。0 なら今取れる */
    waitMs: number;
}

/** 宝を取ろうとした結果 */
export interface TreasureClaim {
    /** 取れたら true、空の間なら false */
    claimed: boolean;
    /** 次に取れるまでの時間 (ms) */
    waitMs: number;
}

/** 宝箱の表示 */
interface TreasureBox {
    /** isEmpty なら、ふたが開いた空の箱を出す */
    show(x: number, z: number, isEmpty: boolean): void;
    hide(): void;
    /** ふたを開けて金貨と「見つけた」の札を見せ、しばらくしてから箱だけを残す */
    open(): void;
    /** 金貨を戻して、ふたを閉める */
    refill(): void;
}

/** この距離 (マス) まで近づいたら取る */
const PICKUP_RADIUS = 1.5;
/** 取得に失敗したとき、次に試すまでの時間 (ms) */
const CLAIM_RETRY_MS = 3000;

const isWaitMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** getTreasure RPC の応答から宝を取り出す。なければ null */
export function parseTreasure(data: unknown): Treasure | null {
    const found = (data as { treasure?: Partial<Treasure> | null } | null)?.treasure;
    if (!found || typeof found.id !== "string") return null;
    const { id, x, z, waitMs } = found;
    if (typeof x !== "number" || typeof z !== "number" || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    return isWaitMs(waitMs) ? { id, x, z, waitMs } : null;
}

/** claimTreasure RPC の応答を読む。形が違えば null */
export function parseTreasureClaim(data: unknown): TreasureClaim | null {
    const { claimed, waitMs } = (data ?? {}) as Partial<TreasureClaim>;
    return typeof claimed === "boolean" && isWaitMs(waitMs) ? { claimed, waitMs } : null;
}

/**
 * ready: 近づけば取れる / waiting: 返事待ち、または空で金貨が戻るのを待っている /
 * leaving: 金貨は戻ったが、そばに立ったままなので、一度離れるのを待っている
 */
type TreasureState = "ready" | "waiting" | "leaving";

/** 宝物の表示と取得。近づくと自動で取る。取れるかどうかはサーバーが決める */
export class TreasureSystem {
    private treasure: Treasure | null = null;
    private loadSeq = 0;
    private state: TreasureState = "ready";
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly box: TreasureBox,
        private readonly fetchTreasure: (worldId: number) => Promise<Treasure | null>,
        /** 通信に失敗したら null を返す */
        private readonly claim: (id: string) => Promise<TreasureClaim | null>,
        private readonly onFound: () => void,
    ) {}

    /** 部屋の宝を読み込んで表示する。入室・再接続・部屋の移動のたびに呼ぶ */
    async load(worldId: number): Promise<void> {
        this.clear();
        const seq = this.loadSeq;
        const treasure = await this.fetchTreasure(worldId);
        if (!treasure || seq !== this.loadSeq) return; // 宝がない、または取得中に別の部屋へ移った
        this.treasure = treasure;
        const isEmpty = treasure.waitMs > 0;
        this.box.show(treasure.x, treasure.z, isEmpty);
        if (isEmpty) this.waitForRefill(treasure.waitMs);
    }

    clear(): void {
        this.loadSeq++;
        clearTimeout(this.timer);
        this.treasure = null;
        this.state = "ready";
        this.box.hide();
    }

    /** 毎フレーム呼ぶ。宝に近づいたら取る */
    update(playerX: number, playerZ: number): void {
        const treasure = this.treasure;
        if (!treasure || this.state === "waiting") return;
        const isNear = Math.hypot(playerX - treasure.x, playerZ - treasure.z) <= PICKUP_RADIUS;
        if (!isNear) {
            this.state = "ready";
            return;
        }
        if (this.state === "leaving") return;
        this.state = "waiting";
        this.pickUp(treasure).catch((e) => console.warn("TreasureSystem.pickUp:", e));
    }

    private async pickUp({ id, x, z }: Treasure): Promise<void> {
        const seq = this.loadSeq;
        const result = await this.claim(id);
        if (seq === this.loadSeq) {
            if (!result) {
                this.timer = setTimeout(() => { this.state = "ready"; }, CLAIM_RETRY_MS);
            } else {
                if (result.claimed) this.box.open();
                else this.box.show(x, z, true);
                this.waitForRefill(result.waitMs);
            }
        }
        if (result?.claimed) this.onFound(); // 返事を待つ間に部屋を移っていても、取れたことは知らせる
    }

    private waitForRefill(waitMs: number): void {
        this.state = "waiting";
        this.timer = setTimeout(() => {
            this.state = "leaving";
            this.box.refill();
        }, waitMs);
    }
}
