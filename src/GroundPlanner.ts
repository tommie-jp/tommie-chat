import {
    GROUND_PLAN_MAX_TEXT, GROUND_PLAN_WAIT_MS, PLAN_ERROR_NOTES, PLAN_REFUSAL_NOTES,
    type GroundPlan, type GroundPlanCell, type GroundPlanNote, type GroundPlanReply,
} from "./GroundPlan";

/** idle: 何も頼んでいない。waiting: 案を待っている。preview: 届いた案を下見で見せている */
export type GroundPlanPhase = "idle" | "waiting" | "preview";

/** 案の下見の表示 */
export interface GroundPlanPreviewLike {
    show(cells: readonly GroundPlanCell[]): void;
    hide(): void;
}

/** 待ち時間を計る道具 (テストで差し替える) */
export interface GroundPlanTimer {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

const REAL_TIMER: GroundPlanTimer = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
/** 頼んだ応答より先に届いた案を、取っておく数 */
const MAX_EARLY_PLANS = 8;

/**
 * 地面の編集の「文章で敷く」の進み具合。指示の文を送り (ask)、届いた案を下見で見せ (receive)、
 * 「敷く」で地面に敷く (confirm) か、やめる (discard)。画面の部品は GroundPlanUI、下見の絵は GroundPlanPreview。
 * 案は、頼んだ番号と合うものだけを使う (同じ人の別のタブが頼んだ案も届くため)
 */
export class GroundPlanner {
    private phaseNow: GroundPlanPhase = "idle";
    private plan: GroundPlan | null = null;
    private messageNow = "";
    private noteNow: GroundPlanNote | null = null;
    private leftNow: number | null = null;
    /** 頼むたびに進める。古い応答と、やめた後に届いた案を見分ける */
    private seq = 0;
    /** 待っている案の番号。応答が来るまでは null */
    private pendingId: number | null = null;
    private early: GroundPlan[] = [];
    /** 頼んだときにいた部屋。案は、この部屋にいる間だけ使う */
    private room: number | null = null;
    private timeout: unknown = null;
    private readonly listeners: (() => void)[] = [];

    constructor(
        /** 指示の文を、サーバーに送る */
        private readonly request: (text: string) => Promise<GroundPlanReply>,
        /** 案のタイルを、地面に敷くよう、サーバーに頼む */
        private readonly lay: (cells: readonly GroundPlanCell[]) => void,
        private readonly preview: GroundPlanPreviewLike,
        private readonly timer: GroundPlanTimer = REAL_TIMER,
        /** 今いる部屋の番号。頼んだ部屋と違う部屋に、案を敷かないために使う */
        private readonly getRoom: () => number = () => 0,
    ) {}

    /** 進み具合か、見せる文が変わったら fn を呼ぶ */
    listen(fn: () => void): void {
        this.listeners.push(fn);
    }

    get phase(): GroundPlanPhase {
        return this.phaseNow;
    }

    /** AI の一言 (そのまま見せる文)。なければ空 */
    get message(): string {
        return this.messageNow;
    }

    /** 利用者に見せる一言 (i18n のキー)。なければ null */
    get note(): GroundPlanNote | null {
        return this.noteNow;
    }

    /** 下見で見せている案の、タイルの枚数 */
    get cellCount(): number {
        return this.plan?.cells.length ?? 0;
    }

    /** 今日あと何回頼めるか。まだ頼んでいなければ null */
    get left(): number | null {
        return this.leftNow;
    }

    /** 指示の文を送って、案を待ち始める。送らなかったら false (文が空か長すぎる、前の案を待っている) */
    ask(text: string): boolean {
        const trimmed = text.trim();
        if (trimmed === "" || this.phaseNow === "waiting") return false;
        if ([...trimmed].length > GROUND_PLAN_MAX_TEXT) {
            this.settle("ground.plan_too_long");
            return false;
        }
        this.drop(); // 下見を出していたら、消して頼み直す
        const seq = this.seq;
        this.room = this.getRoom();
        this.phaseNow = "waiting";
        this.timeout = this.timer.set(() => {
            if (seq === this.seq) this.settle("ground.plan_timeout");
        }, GROUND_PLAN_WAIT_MS);
        this.notify();
        this.request(trimmed)
            .then((reply) => {
                if (seq !== this.seq) return; // 待つ間に、やめたか、時間切れになった
                if (!reply.ok) {
                    this.settle(PLAN_REFUSAL_NOTES[reply.reason]);
                    return;
                }
                this.pendingId = reply.id;
                this.leftNow = reply.left;
                const early = this.early.find((plan) => plan.id === reply.id);
                if (early) this.accept(early);
            })
            .catch((e) => {
                console.warn("GroundPlanner.ask:", e);
                if (seq === this.seq) this.settle("ground.plan_failed");
            });
        return true;
    }

    /** サーバーから案が届いた。待っている番号の案だけを使う */
    receive(plan: GroundPlan): void {
        if (this.phaseNow !== "waiting") return;
        if (this.pendingId === null) {
            // 応答より先に届いた。番号が分かるまで取っておく
            if (this.early.length < MAX_EARLY_PLANS) this.early.push(plan);
            return;
        }
        if (plan.id === this.pendingId) this.accept(plan);
    }

    /** 下見の案を、地面に敷く。下見を出していなければ何もしない。頼んだ部屋を出た後なら、敷かずにやめる */
    confirm(): void {
        if (this.phaseNow !== "preview" || !this.plan) return;
        const cells = this.plan.cells;
        const isSameRoom = this.room === this.getRoom();
        this.drop();
        this.notify();
        if (isSameRoom) this.lay(cells);
    }

    /** 待っている案か、下見か、出している文をやめる。やめる物がなければ false */
    discard(): boolean {
        if (this.phaseNow === "idle" && this.messageNow === "" && this.noteNow === null) return false;
        this.drop();
        this.notify();
        return true;
    }

    private accept(plan: GroundPlan): void {
        if (this.room !== this.getRoom()) { // 待つ間に部屋を移った。前の部屋の案は見せない
            this.drop();
            this.notify();
            return;
        }
        if (plan.error) {
            this.settle(PLAN_ERROR_NOTES[plan.error]);
            return;
        }
        const room = this.room;
        this.drop();
        this.room = room; // 下見の間も、頼んだ部屋を覚えておく (「敷く」のときに確かめる)
        this.messageNow = plan.message;
        this.noteNow = plan.clipped ? "ground.plan_clipped" : null;
        if (plan.cells.length > 0) {
            this.plan = plan;
            this.phaseNow = "preview";
            this.preview.show(plan.cells);
        } else if (this.messageNow === "" && this.noteNow === null) {
            this.noteNow = "ground.plan_nothing"; // 今と同じ地面だった
        }
        this.notify();
    }

    /** 案を待つのをやめて、note を見せる */
    private settle(note: GroundPlanNote): void {
        this.drop();
        this.noteNow = note;
        this.notify();
    }

    /** 何も頼んでいない状態に戻す。この後に届く応答と案は使わない */
    private drop(): void {
        this.seq++;
        if (this.timeout !== null) this.timer.clear(this.timeout);
        this.timeout = null;
        this.pendingId = null;
        this.early = [];
        this.room = null;
        this.plan = null;
        this.messageNow = "";
        this.noteNow = null;
        this.phaseNow = "idle";
        this.preview.hide();
    }

    private notify(): void {
        for (const fn of this.listeners) fn();
    }
}
