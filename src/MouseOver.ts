import { PointerEventTypes, type Scene } from "@babylonjs/core";

/** マウスの下を調べる間隔 */
export const PICK_INTERVAL_MS = 80;
/** 同じ相手の上でこの時間止まったら、名前や情報を出す。ボタンのツールチップ (custom-tooltip.js) と同じ */
const REST_MS = 400;
/** これまでの動きは手の震えとして、止まっているとみなす */
const REST_RADIUS_PX = 4;

/** 同じ相手の上にとどまっている記録 */
interface Stay {
    readonly target: unknown;
    /** 待ち始めた時刻と、そのときのマウスの位置 */
    readonly since: number;
    readonly x: number;
    readonly y: number;
    readonly hasRested: boolean;
}

/** マウスが 3D の画面の上にあるか、同じ相手の上で止まったか。指やペンは数えない */
export class MouseOver {
    private isInside = false;
    private isPressed = false;
    private stay: Stay | null = null;

    /** onLeave は、マウスが画面の外やパネルの上へ出たときに呼ぶ */
    constructor(private readonly scene: Scene, onLeave: () => void) {
        scene.onPointerObservable.add((info) => {
            this.isInside = (info.event as PointerEvent).pointerType === "mouse";
        }, PointerEventTypes.POINTERMOVE);
        scene.getEngine().onCanvasPointerOutObservable.add(() => {
            this.isInside = false;
            this.stay = null;
            onLeave();
        });
        if (typeof window === "undefined") return; // テスト (Node) にはない
        // 右ドラッグは GameScene が止めて Babylon に届かないので、それより先に window で受ける
        for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
            window.addEventListener(type, (e) => { this.isPressed = e.buttons !== 0; }, true);
        }
    }

    get isOver(): boolean {
        return this.isInside;
    }

    /**
     * マウスの下の相手を渡して、決まった間隔で呼ぶ。何もなければ null を渡す。同じ相手の上でしばらく止まると true になり、
     * その後は動かしても、相手から外れるかボタンを押すまで true のまま
     */
    restsOn(target: unknown, now: number): boolean {
        if (target === null || this.isPressed) {
            this.stay = null;
            return false;
        }
        const { pointerX: x, pointerY: y } = this.scene;
        const { stay } = this;
        if (stay && stay.target === target) {
            if (stay.hasRested) return true;
            if (Math.hypot(x - stay.x, y - stay.y) <= REST_RADIUS_PX) {
                const hasRested = now - stay.since >= REST_MS;
                if (hasRested) this.stay = { ...stay, hasRested };
                return hasRested;
            }
        }
        this.stay = { target, since: now, x, y, hasRested: false };
        return false;
    }
}
