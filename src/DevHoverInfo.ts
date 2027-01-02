import type { Scene } from "@babylonjs/core";
import type { InfoRow } from "./DevInfo";

/** 中身を調べる間隔。経過時間や歩く相手の位置も、この間隔で新しくする */
const UPDATE_INTERVAL_MS = 100;
/** マウスの先と枠の間 (px) */
const POINTER_GAP_PX = 18;

/** 枠の置き場所。マウスの右下に置き、画面からはみ出すなら反対側へ回す */
export function placeBeside(pointer: number, size: number, viewport: number): number {
    const after = pointer + POINTER_GAP_PX;
    if (after + size <= viewport) return after;
    return Math.max(0, pointer - POINTER_GAP_PX - size);
}

/** 開発者モードのとき、マウスを載せて止めた物の情報を、マウスの横の枠に出す */
export class DevHoverInfo {
    private readonly box: HTMLElement;
    private nextUpdateAt = 0;

    constructor(
        private readonly scene: Scene,
        /** マウスを載せて止めた物の情報。何もなければ null */
        private readonly describe: () => readonly InfoRow[] | null,
    ) {
        this.box = document.createElement("div");
        this.box.id = "dev-hover-info";
        this.box.hidden = true;
        document.body.append(this.box);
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
        style.left = `${placeBeside(canvas.left + this.scene.pointerX, offsetWidth, window.innerWidth)}px`;
        style.top = `${placeBeside(canvas.top + this.scene.pointerY, offsetHeight, window.innerHeight)}px`;
    }
}
