import { PointerEventTypes, type Scene } from "@babylonjs/core";

/** マウスの下を調べる間隔 */
export const PICK_INTERVAL_MS = 80;
/** 同じ相手の上でこの時間止まったら、名前や情報を出す。ボタンのツールチップ (custom-tooltip.js) と同じ */
const REST_MS = 400;
/** これまでの動きは手の震えとして、止まっているとみなす */
const REST_RADIUS_PX = 4;
/** 指は、押した所からここまでの動きを震えとみなす。Babylon がタップとドラッグを分ける幅 (DragMovementThreshold) と同じ */
const HOLD_RADIUS_PX = 10;
/** 指を離した後も、出した名前や情報をこの時間残す */
const LINGER_MS = 2000;

/** 同じ相手の上にとどまっている記録 */
interface Stay {
    readonly target: unknown;
    /** 待ち始めた時刻と、そのときのマウスの位置 */
    readonly since: number;
    readonly x: number;
    readonly y: number;
    readonly hasRested: boolean;
}

/** 指 (やペン) の長押し。マウスを載せる代わりになる */
interface Hold {
    readonly pointerId: number;
    /** 押した所 */
    readonly x: number;
    readonly y: number;
    readonly isDown: boolean;
    /** 離した後、この時刻まで続ける。離してから最初に調べたときに決める */
    readonly until: number | null;
}

/**
 * マウスが 3D の画面の上にあるか、同じ相手の上で止まったか。
 * 指では載せられないので、長押しを「載せて止めた」として扱う。指を動かせばカメラを回すドラッグなので、数えない
 */
export class MouseOver {
    private isInside = false;
    private isPressed = false;
    private stay: Stay | null = null;
    private hold: Hold | null = null;

    /** onLeave は、マウスが画面の外やパネルの上へ出たときと、指で触れ直したときに呼ぶ */
    constructor(private readonly scene: Scene, onLeave: () => void) {
        scene.onPointerObservable.add((info) => {
            this.isInside = (info.event as PointerEvent).pointerType === "mouse";
        }, PointerEventTypes.POINTERMOVE);
        scene.onPointerObservable.add((info) => {
            const { pointerType, pointerId, isPrimary } = info.event as PointerEvent;
            if (pointerType === "mouse") return;
            // 前の長押しで出した物は、次に触れたら消す。2 本目の指はピンチなので、長押しもやめる
            this.stay = null;
            this.hold = isPrimary ? { pointerId, x: scene.pointerX, y: scene.pointerY, isDown: true, until: null } : null;
            onLeave();
        }, PointerEventTypes.POINTERDOWN);
        scene.getEngine().onCanvasPointerOutObservable.add(() => {
            // 指は、離しただけでも「外へ出た」と知らされることがある。長押しは、離した後も残す
            if (this.hold) return;
            this.isInside = false;
            this.stay = null;
            onLeave();
        });
        if (typeof window === "undefined") return; // テスト (Node) にはない
        // 右ドラッグは GameScene が止めて Babylon に届かないので、それより先に window で受ける。指を画面の外で離しても、ここなら届く
        for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
            window.addEventListener(type, (e) => {
                if (e.pointerType === "mouse") this.isPressed = e.buttons !== 0;
                else if (type === "pointerup" || type === "pointercancel") this.release(e.pointerId);
            }, true);
        }
    }

    get isOver(): boolean {
        return this.isInside || this.hold !== null;
    }

    /**
     * マウスの下の相手を渡して、決まった間隔で呼ぶ。何もなければ null を渡す。同じ相手の上でしばらく止まると true になり、
     * その後は動かしても、相手から外れるかボタンを押すまで true のまま。指の長押しは、離した後もしばらく true のまま
     */
    restsOn(target: unknown, now: number): boolean {
        const hadHold = this.hold !== null;
        if (this.hold) this.hold = this.continueHold(this.hold, target, now);
        if (target === null || this.isPressed || (hadHold && !this.hold)) {
            this.stay = null;
            return false;
        }
        const { pointerX: x, pointerY: y } = this.scene;
        const { stay } = this;
        if (stay && stay.target === target) {
            if (stay.hasRested) return true;
            // 指の震えは continueHold で見る
            if (this.hold || Math.hypot(x - stay.x, y - stay.y) <= REST_RADIUS_PX) {
                const hasRested = now - stay.since >= REST_MS;
                if (hasRested) this.stay = { ...stay, hasRested };
                return hasRested;
            }
        }
        this.stay = { target, since: now, x, y, hasRested: false };
        return false;
    }

    /** 指を離した。長押しで何かを出していれば、しばらく続ける */
    private release(pointerId: number): void {
        if (pointerId !== this.hold?.pointerId) return;
        this.hold = this.stay?.hasRested ? { ...this.hold, isDown: false } : null;
    }

    /** 長押しが続いていれば、その記録。終わっていれば null */
    private continueHold(hold: Hold, target: unknown, now: number): Hold | null {
        const { stay } = this;
        if (hold.isDown) {
            // 止まる前に動かしたら、カメラを回すドラッグ
            const moved = Math.hypot(this.scene.pointerX - hold.x, this.scene.pointerY - hold.y);
            return stay?.hasRested || moved <= HOLD_RADIUS_PX ? hold : null;
        }
        // 離した後は、出した相手がそこにいる間だけ続ける。入れ替わった相手には出さない
        const until = hold.until ?? now + LINGER_MS;
        if (!stay?.hasRested || target !== stay.target || now >= until) return null;
        return hold.until === null ? { ...hold, until } : hold;
    }
}
