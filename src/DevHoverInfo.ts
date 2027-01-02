import { PointerEventTypes, type Scene } from "@babylonjs/core";
import type { InfoRow } from "./DevInfo";

/** 中身を調べる間隔。経過時間や歩く相手の位置も、この間隔で新しくする */
const UPDATE_INTERVAL_MS = 100;
/** マウスの先と枠の間 (px) */
const POINTER_GAP_PX = 18;
/** 指の先と枠の間 (px)。枠が指に隠れない広さ */
const FINGER_GAP_PX = 48;
/** 名前の札と枠の間 (px) */
const LABEL_GAP_PX = 8;

/** 枠の置き場所。マウスの右下に置き、画面からはみ出すなら反対側へ回す */
export function placeBeside(pointer: number, size: number, viewport: number): number {
    const after = pointer + POINTER_GAP_PX;
    if (after + size <= viewport) return after;
    return Math.max(0, pointer - POINTER_GAP_PX - size);
}

/** 指の長押しのときの、枠の横の置き場所。指を中心にし、画面からはみ出さない */
export function placeCentered(pointer: number, size: number, viewport: number): number {
    return Math.max(0, Math.min(pointer - size / 2, viewport - size));
}

/**
 * 指の長押しのときの、枠の縦の置き場所。指で隠れないよう、指の上に置く。名前の札 (上の端が labelTop) が出ていれば、その上に置く。
 * 上に入り切らなければ、札にも指にも重ねず、指の下に置く
 */
export function placeAbove(pointer: number, size: number, viewport: number, labelTop: number | null): number {
    const above = Math.min(pointer - FINGER_GAP_PX, (labelTop ?? Infinity) - LABEL_GAP_PX) - size;
    if (above >= 0) return above;
    return Math.max(0, Math.min(pointer + FINGER_GAP_PX, viewport - size));
}

/** 開発者モードのとき、マウスを載せて止めた物 (指なら長押しした物) の情報を、マウスの横 (指なら上) の枠に出す */
export class DevHoverInfo {
    private readonly box: HTMLElement;
    private nextUpdateAt = 0;
    private isFinger = false;

    constructor(
        private readonly scene: Scene,
        /** マウスを載せて止めた物の情報。何もなければ null */
        private readonly describe: () => readonly InfoRow[] | null,
        /** その物の名前の札の上の端の、画面での高さ (CSS px。scene.pointerY と同じ測り方)。札を出していなければ null */
        private readonly labelTop: () => number | null,
    ) {
        this.box = document.createElement("div");
        this.box.id = "dev-hover-info";
        this.box.hidden = true;
        document.body.append(this.box);
        scene.onPointerObservable.add((info) => {
            this.isFinger = (info.event as PointerEvent).pointerType !== "mouse";
        }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERMOVE);
        scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    private update(now: number): void {
        if (now < this.nextUpdateAt) return;
        this.nextUpdateAt = now + UPDATE_INTERVAL_MS;
        const rows = document.body.classList.contains("dev-mode") ? this.describe() : null;
        this.box.hidden = rows === null;
        if (!rows) return;
        // 名前は利用者が付けるので、HTML としては読ませない
        const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n");
        if (this.box.textContent !== text) this.box.textContent = text;
        this.place();
    }

    private place(): void {
        const canvas = this.scene.getEngine().getRenderingCanvas()?.getBoundingClientRect();
        if (!canvas) return;
        const { offsetWidth, offsetHeight, style } = this.box;
        const x = canvas.left + this.scene.pointerX;
        const y = canvas.top + this.scene.pointerY;
        const left = this.isFinger ? placeCentered(x, offsetWidth, window.innerWidth) : placeBeside(x, offsetWidth, window.innerWidth);
        const labelTop = this.labelTop();
        const top = this.isFinger
            ? placeAbove(y, offsetHeight, window.innerHeight, labelTop === null ? null : canvas.top + labelTop)
            : placeBeside(y, offsetHeight, window.innerHeight);
        style.left = `${left}px`;
        style.top = `${top}px`;
    }
}
