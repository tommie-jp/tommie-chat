import { isGold } from "./GoldDisplay";
import { TreasureChest, type Treasure, type TreasureBoxView, type TreasureClaim, type TreasureGain, type TreasureInfo } from "./TreasureChest";

export type { Treasure, TreasureClaim };

const isWaitMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function parseTreasure(data: unknown): Treasure | null {
    const { id, x, z, waitMs, zombie } = (data ?? {}) as Partial<Treasure>;
    if (typeof id !== "string" || typeof x !== "number" || typeof z !== "number") return null;
    return Number.isFinite(x) && Number.isFinite(z) && isWaitMs(waitMs) ? { id, x, z, waitMs, zombie: zombie === true } : null;
}

/** getTreasures RPC の応答から宝を取り出す。形が違う宝は除く */
export function parseTreasures(data: unknown): Treasure[] {
    const found = (data as { treasures?: unknown } | null)?.treasures;
    return Array.isArray(found) ? found.map(parseTreasure).filter((t) => t !== null) : [];
}

/** claimTreasure RPC の応答を読む。形が違えば null */
export function parseTreasureClaim(data: unknown): TreasureClaim | null {
    const { claimed, waitMs, restMs, amount, gold } = (data ?? {}) as Partial<TreasureClaim>;
    if (typeof claimed !== "boolean" || !isWaitMs(waitMs) || !isWaitMs(restMs)) return null;
    if (!claimed) return { claimed, waitMs, restMs, amount: null, gold: null };
    return isGold(amount) && isGold(gold) ? { claimed, waitMs, restMs, amount, gold } : null;
}

/** 部屋にある宝箱をまとめて扱う。箱は部屋の全員で共通 */
export class TreasureSystem {
    private chests: TreasureChest[] = [];
    /** 作った表示は、部屋を移っても使い回す */
    private readonly boxes: TreasureBoxView[] = [];
    private loadSeq = 0;

    constructor(
        private readonly createBox: () => TreasureBoxView,
        private readonly fetchTreasures: (worldId: number) => Promise<Treasure[]>,
        /** 通信に失敗したら null を返す */
        private readonly claim: (id: string) => Promise<TreasureClaim | null>,
        /** 自分が取れた。gold は増えた後の所持数 */
        private readonly onFound: (gold: number | null) => void,
        /** 近くで、ほかの人か、自分のほかの画面が取れた */
        private readonly onFoundElsewhere: () => void,
    ) {}

    /** 部屋の宝を読み込んで表示する。入室・再接続・部屋の移動のたびに呼ぶ */
    async load(worldId: number): Promise<void> {
        this.clear();
        const seq = this.loadSeq;
        const treasures = await this.fetchTreasures(worldId);
        if (seq !== this.loadSeq) return; // 取得中に別の部屋へ移った
        while (this.boxes.length < treasures.length) this.boxes.push(this.createBox());
        this.chests = treasures.map((t, i) => new TreasureChest(t, this.boxes[i], this.claim, this.onFound, this.onFoundElsewhere));
    }

    clear(): void {
        this.loadSeq++;
        for (const chest of this.chests) chest.remove();
        this.chests = [];
    }

    /** 誰かが宝を取った知らせ。gain は取った人と額 (分からなければ null) */
    onTaken(id: string, waitMs: number, gain: TreasureGain | null): void {
        this.chests.find((chest) => chest.id === id)?.onTaken(waitMs, gain);
    }

    /**
     * 画面がタップされたときに呼ぶ。箱に当たっていれば名前を出し、箱の位置を返す。
     * missOf は、(x, z) の箱の中心からタップがどれだけずれたか。外れていれば null
     */
    tap(missOf: (x: number, z: number) => number | null): { x: number; z: number } | null {
        let hit: TreasureChest | null = null;
        let least = Infinity;
        for (const chest of this.chests) {
            const miss = missOf(chest.position.x, chest.position.z);
            if (miss === null || miss >= least) continue;
            hit = chest;
            least = miss;
        }
        hit?.onTap();
        return hit?.position ?? null;
    }

    /** マウスを載せて止めた箱。なければ null */
    get hovered(): TreasureInfo | null {
        return this.chests.find((chest) => chest.isHovered)?.info ?? null;
    }

    /** その箱の札の上の端の、画面での高さ (CSS px)。なければ null */
    get hoveredLabelTop(): number | null {
        return this.chests.find((chest) => chest.isHovered)?.labelTop ?? null;
    }

    /** 毎フレーム呼ぶ。宝に近づいたら取る */
    update(playerX: number, playerZ: number): void {
        for (const chest of this.chests) chest.update(playerX, playerZ);
    }
}
