/** サーバーが置く宝物 (nakama/go_src/treasure.go の treasureDef) */
export interface Treasure {
    id: string;
    x: number;
    z: number;
}

/** 宝の箱の表示 */
interface TreasureBox {
    show(x: number, z: number): void;
    hide(): void;
    /** ふたを開け、しばらくしてから自分で消える */
    open(): void;
}

/** この距離 (マス) まで近づいたら取る */
const PICKUP_RADIUS = 1.5;
/** 取得に失敗したとき、次に試すまでの時間 (ms) */
const CLAIM_RETRY_MS = 3000;

/** getTreasure RPC の応答から宝を取り出す。なければ null */
export function parseTreasure(data: unknown): Treasure | null {
    const found = (data as { treasure?: Partial<Treasure> | null } | null)?.treasure;
    if (!found || typeof found.id !== "string") return null;
    const { id, x, z } = found;
    if (typeof x !== "number" || typeof z !== "number" || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    return { id, x, z };
}

/** 宝物の表示と取得。近づくと自動で取る。1 人 1 回かどうかはサーバーが決める */
export class TreasureSystem {
    private treasure: Treasure | null = null;
    private loadSeq = 0;
    /** 取得の返事を待っている間と、失敗してから次に試すまでの間は true */
    private claiming = false;

    constructor(
        private readonly box: TreasureBox,
        private readonly fetchTreasure: (worldId: number) => Promise<Treasure | null>,
        /** 初めて取れたら true、取得済みなら false、失敗したら null を返す */
        private readonly claim: (id: string) => Promise<boolean | null>,
        private readonly onFound: () => void,
    ) {}

    /** 部屋の宝を読み込んで表示する。入室・再接続・部屋の移動のたびに呼ぶ */
    async load(worldId: number): Promise<void> {
        this.clear();
        const seq = this.loadSeq;
        const treasure = await this.fetchTreasure(worldId);
        if (!treasure || seq !== this.loadSeq) return; // 宝がない、または取得中に別の部屋へ移った
        this.treasure = treasure;
        this.box.show(treasure.x, treasure.z);
    }

    clear(): void {
        this.loadSeq++;
        this.treasure = null;
        this.claiming = false;
        this.box.hide();
    }

    /** 毎フレーム呼ぶ。宝に近づいたら取る */
    update(playerX: number, playerZ: number): void {
        const treasure = this.treasure;
        if (!treasure || this.claiming) return;
        if (Math.hypot(playerX - treasure.x, playerZ - treasure.z) > PICKUP_RADIUS) return;
        this.claiming = true;
        this.pickUp(treasure.id).catch((e) => console.warn("TreasureSystem.pickUp:", e));
    }

    private async pickUp(id: string): Promise<void> {
        const seq = this.loadSeq;
        const claimed = await this.claim(id);
        if (claimed === null) {
            setTimeout(() => { if (seq === this.loadSeq) this.claiming = false; }, CLAIM_RETRY_MS);
            return;
        }
        if (seq === this.loadSeq) {
            this.treasure = null;
            if (claimed) this.box.open();
            else this.box.hide();
        }
        if (claimed) this.onFound(); // 返事を待つ間に部屋を移っていても、取れたことは知らせる
    }
}
