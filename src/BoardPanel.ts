import { PAPER_HEIGHT, PAPER_WIDTH, drawBoardText, loadBoardPicture } from "./BoardText";
import { t } from "./i18n";

let isOpen = false;

/** 表示名の入力など、ほかの大きな表示 (.dn-modal) が閉じるまで待つ */
export function waitForOtherModals(): Promise<void> {
    const isBusy = (): boolean => document.querySelector(".dn-modal") !== null;
    if (!isBusy()) return Promise.resolve();
    return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
            if (isBusy()) return;
            observer.disconnect();
            resolve();
        });
        observer.observe(document.body, { childList: true });
    });
}

/** 掲示板の文を、画面いっぱいに大きく出す。どこかを押すか Esc で閉じる。出せなければ false */
export function openBoardPanel(text: string): boolean {
    if (isOpen) return false;
    const canvas = document.createElement("canvas");
    canvas.width = PAPER_WIDTH;
    canvas.height = PAPER_HEIGHT;
    canvas.className = "board-modal-paper";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", text);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        console.warn("BoardPanel: 2D の canvas を使えないため、掲示板を大きく出せません");
        return false;
    }
    drawBoardText(ctx, text, null);
    void loadBoardPicture().then((picture) => { if (picture) drawBoardText(ctx, text, picture); }); // 失敗は loadBoardPicture が知らせる

    const close = document.createElement("button");
    close.type = "button";
    close.className = "board-modal-close";
    close.textContent = t("board.close");

    const overlay = document.createElement("div");
    overlay.className = "dn-modal board-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.append(canvas, close);

    // 開いている間に押したキーは、裏のゲームに渡さない。開く前から押していたキーは、離したことを渡して、歩き続けないようにする
    const pressed = new Set<string>();
    const onKeyDown = (e: KeyboardEvent): void => {
        e.stopPropagation();
        if (e.repeat) { // 開く前から押しているキーのこともある。読む前に閉じないよう、何もしない
            e.preventDefault();
            return;
        }
        pressed.add(e.code);
        if (e.key === "Escape") closePanel();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
        if (pressed.delete(e.code)) e.stopPropagation();
    };
    // 手前に出ている通知を押したら、通知から開く画面を隠さないよう閉じる
    const onToastClick = (e: MouseEvent): void => {
        if ((e.target as Element | null)?.closest("#toast-container")) closePanel();
    };
    const closePanel = (): void => {
        document.removeEventListener("keydown", onKeyDown, true);
        document.removeEventListener("keyup", onKeyUp, true);
        document.removeEventListener("click", onToastClick, true);
        overlay.remove();
        isOpen = false;
    };
    // 開いたときのタップの続きの click で、すぐ閉じないよう、この上で押し始めたときだけ閉じる
    let isPressed = false;
    overlay.addEventListener("pointerdown", () => { isPressed = true; });
    overlay.addEventListener("click", (e) => {
        const isByKey = e.detail === 0; // ボタンを Enter で押したとき
        if (isPressed || isByKey) closePanel();
    });
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("click", onToastClick, true);
    document.body.append(overlay);
    close.focus();
    isOpen = true;
    return true;
}
