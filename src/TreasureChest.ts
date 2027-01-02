/** サーバーが置く宝物 (nakama/go_src/treasure.go) */
export interface Treasure {
    id: string;
    x: number;
    z: number;
    /** 次に取れるまでの時間 (ms)。0 なら今取れる */
    waitMs: number;
    /** そばにゾンビがいて、もらえる額が多い。赤い箱にする */
    zombie: boolean;
}

/** 宝を取ろうとした結果 */
export interface TreasureClaim {
    /** 取れたら true。false なら、理由は下の 2 つで分かる (どちらも 0 なら、箱から離れている) */
    claimed: boolean;
    /** 空の箱に金貨が戻るまでの時間 (ms) */
    waitMs: number;
    /** 取ったばかりの自分が、また取れるまでの時間 (ms) */
    restMs: number;
    /** 取れたときだけ、増えたゴールド */
    amount: number | null;
    /** 取れたときだけ、増えた後のゴールドの所持数 */
    gold: number | null;
}

/** 誰かが宝から手に入れたゴールド */
export interface TreasureGain {
    amount: number;
    /** 自分が取ったか (自分のほかの画面で取ったときも true) */
    isMine: boolean;
}

/** 宝箱の表示 */
export interface TreasureBoxView {
    /** マウスを載せて止めた */
    readonly isHovered: boolean;
    /** 出している札の上の端の、画面での高さ (CSS px)。出していなければ null */
    readonly labelTop: number | null;
    /** isEmpty なら、ふたが開いた空の箱を出す。isRed なら赤い箱にする */
    show(x: number, z: number, isEmpty: boolean, isRed: boolean): void;
    hide(): void;
    /** ふたを開けて金貨を見せ、しばらくしてから箱だけを残す。取った額も札で出す (分からなければ null) */
    open(gain: TreasureGain | null): void;
    /** 金貨を戻して、ふたを閉める */
    refill(): void;
    /** 自分がまた取れるまでの残り時間を、札で知らせる */
    showRest(restMs: number): void;
    /** プレイヤーが名前の読める距離に入った、または出た */
    setNear(isNear: boolean): void;
    /** 名前をしばらく出す */
    showName(): void;
}

/** この距離 (マス) まで近づいたら取る */
const PICKUP_RADIUS = 1.5;
/** この距離 (マス) まで近づいたら名前が読める */
const NAME_RADIUS = 5;
/** ほかの人が取った音は、この距離 (マス) までの人にだけ聞こえる */
const HEARING_RADIUS = 10;
/** 取得に失敗したとき、次に試すまでの時間 (ms) */
const CLAIM_RETRY_MS = 3000;

/**
 * ready: 近づけば取れる / claiming: 取得の返事待ち / empty: 空で、金貨が戻るのを待っている /
 * leaving: 金貨が戻ったか、まだ取れないと言われた。そばに立ったまま取り続けないよう、一度離れるのを待っている
 */
type TreasureState = "ready" | "claiming" | "empty" | "leaving";

/** 開発者モードで出す情報 */
export interface TreasureInfo extends Treasure {
    state: TreasureState;
}

/** 1 個の宝箱。近づくと自動で取る。取れるかどうかはサーバーが決める */
export class TreasureChest {
    private state: TreasureState = "ready";
    private timer: ReturnType<typeof setTimeout> | undefined;
    private isRemoved = false;
    private isNameNear = false;
    /** プレイヤーまでの距離 (マス)。まだ分からない間は遠いとみなす */
    private distance = Infinity;

    constructor(
        private readonly treasure: Treasure,
        private readonly box: TreasureBoxView,
        /** 通信に失敗したら null を返す */
        private readonly claim: (id: string) => Promise<TreasureClaim | null>,
        /** 自分が取れた。gold は増えた後の所持数 */
        private readonly onFound: (gold: number | null) => void,
        /** 近くで、ほかの人か、自分のほかの画面が取れた */
        private readonly onFoundElsewhere: () => void,
    ) {
        const isEmpty = treasure.waitMs > 0;
        box.show(treasure.x, treasure.z, isEmpty, treasure.zombie);
        if (isEmpty) this.waitForRefill(treasure.waitMs);
    }

    get id(): string {
        return this.treasure.id;
    }

    get position(): { x: number; z: number } {
        return { x: this.treasure.x, z: this.treasure.z };
    }

    get isHovered(): boolean {
        return this.box.isHovered;
    }

    get labelTop(): number | null {
        return this.box.labelTop;
    }

    get info(): TreasureInfo {
        return { ...this.treasure, state: this.state };
    }

    /** 箱がタップされた */
    onTap(): void {
        this.box.showName();
    }

    /** 箱を画面から消す。この後は使わない */
    remove(): void {
        this.isRemoved = true;
        clearTimeout(this.timer);
        this.box.hide();
    }

    /** 誰かが宝を取った知らせ。取った本人にも届く (取得の返事との前後は決まっていない) */
    onTaken(waitMs: number, gain: TreasureGain | null): void {
        if (this.state === "empty") return;
        const isMyClaim = gain?.isMine && this.state === "claiming"; // 取得の返事が後から届き、そこで onFound を呼ぶ
        this.box.open(gain);
        if (gain && !isMyClaim && this.distance <= HEARING_RADIUS) this.onFoundElsewhere();
        this.waitForRefill(waitMs);
    }

    /** 毎フレーム呼ぶ。宝に近づいたら取る */
    update(playerX: number, playerZ: number): void {
        this.distance = Math.hypot(playerX - this.treasure.x, playerZ - this.treasure.z);
        const isNameNear = this.distance <= NAME_RADIUS;
        if (isNameNear !== this.isNameNear) {
            this.isNameNear = isNameNear;
            this.box.setNear(isNameNear);
        }
        if (this.state === "claiming" || this.state === "empty") return;
        if (this.distance > PICKUP_RADIUS) {
            this.state = "ready";
            return;
        }
        if (this.state === "leaving") return;
        this.state = "claiming";
        this.pickUp().catch((e) => console.warn("TreasureChest.pickUp:", e));
    }

    private async pickUp(): Promise<void> {
        const result = await this.claim(this.treasure.id);
        if (!this.isRemoved) {
            if (result?.claimed) {
                this.box.open(result.amount === null ? null : { amount: result.amount, isMine: true });
                this.waitForRefill(result.waitMs);
            } else if (this.state === "claiming") { // empty なら、先を越した人の知らせが届いて、もう開いている
                this.onRefused(result);
            }
        }
        if (result?.claimed) this.onFound(result.gold); // 返事を待つ間に部屋を移っていても、取れたことは知らせる
    }

    /** 取れなかった。result が null なら通信の失敗 */
    private onRefused(result: TreasureClaim | null): void {
        if (result && result.waitMs > 0) {
            this.onTaken(result.waitMs, null);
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
