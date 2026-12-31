import { isGold } from "./GoldDisplay";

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
    /** 取れたら true。false なら、理由は下の 2 つで分かる (どちらも 0 なら、箱から離れている) */
    claimed: boolean;
    /** 空の箱に金貨が戻るまでの時間 (ms) */
    waitMs: number;
    /** 取ったばかりの自分が、また取れるまでの時間 (ms) */
    restMs: number;
    /** 取れたときだけ、増えた後のゴールドの所持数 */
    gold: number | null;
}

/** 宝箱の表示 */
interface TreasureBox {
    /** isEmpty なら、ふたが開いた空の箱を出す */
    show(x: number, z: number, isEmpty: boolean): void;
    hide(): void;
    /** ふたを開けて金貨を見せ、しばらくしてから箱だけを残す。自分が取ったときは「見つけた」の札も出す */
    open(isMine: boolean): void;
    /** 金貨を戻して、ふたを閉める */
    refill(): void;
    /** 自分がまた取れるまでの残り時間を、札で知らせる */
    showRest(restMs: number): void;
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
    const { claimed, waitMs, restMs, gold } = (data ?? {}) as Partial<TreasureClaim>;
    if (typeof claimed !== "boolean" || !isWaitMs(waitMs) || !isWaitMs(restMs)) return null;
    if (!claimed) return { claimed, waitMs, restMs, gold: null };
    return isGold(gold) ? { claimed, waitMs, restMs, gold } : null;
}

/**
 * ready: 近づけば取れる / claiming: 取得の返事待ち / empty: 空で、金貨が戻るのを待っている /
 * leaving: 金貨が戻ったか、まだ取れないと言われた。そばに立ったまま取り続けないよう、一度離れるのを待っている
 */
type TreasureState = "ready" | "claiming" | "empty" | "leaving";

/** 宝物の表示と取得。箱は部屋の全員で共通。近づくと自動で取る。取れるかどうかはサーバーが決める */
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
        /** 自分が取れた。gold は増えた後の所持数 */
        private readonly onFound: (gold: number | null) => void,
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

    /** 誰かが宝を取った知らせ。取った本人にも届く (取得の返事との前後は決まっていない) */
    onTaken(id: string, waitMs: number): void {
        if (this.treasure?.id !== id || this.state === "empty") return;
        this.box.open(false);
        this.waitForRefill(waitMs);
    }

    /** 毎フレーム呼ぶ。宝に近づいたら取る */
    update(playerX: number, playerZ: number): void {
        const treasure = this.treasure;
        if (!treasure || this.state === "claiming" || this.state === "empty") return;
        const isNear = Math.hypot(playerX - treasure.x, playerZ - treasure.z) <= PICKUP_RADIUS;
        if (!isNear) {
            this.state = "ready";
            return;
        }
        if (this.state === "leaving") return;
        this.state = "claiming";
        this.pickUp(treasure.id).catch((e) => console.warn("TreasureSystem.pickUp:", e));
    }

    private async pickUp(id: string): Promise<void> {
        const seq = this.loadSeq;
        const result = await this.claim(id);
        if (seq === this.loadSeq) {
            if (result?.claimed) {
                this.box.open(true);
                this.waitForRefill(result.waitMs);
            } else if (this.state === "claiming") { // empty なら、先を越した人の知らせが届いて、もう開いている
                this.onRefused(id, result);
            }
        }
        if (result?.claimed) this.onFound(result.gold); // 返事を待つ間に部屋を移っていても、取れたことは知らせる
    }

    /** 取れなかった。result が null なら通信の失敗 */
    private onRefused(id: string, result: TreasureClaim | null): void {
        if (result && result.waitMs > 0) {
            this.onTaken(id, result.waitMs);
        } else if (result && result.restMs > 0) {
            this.box.showRest(result.restMs);
            this.state = "leaving";
        } else {
            this.timer = setTimeout(() => { this.state = "ready"; }, CLAIM_RETRY_MS);
        }
    }

    private waitForRefill(waitMs: number): void {
        this.state = "empty";
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.state = "leaving";
            this.box.refill();
        }, waitMs);
    }
}
