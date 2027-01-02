import type { GroundEditor } from "./GroundEditor";
import type { GroundKindName } from "./GroundTiles";
import { t } from "./i18n";

/** メニューの項目の頭に付ける印 (ほかの項目と同じ。開いている間は ✓) */
const MENU_ON = "✓ ";
const MENU_OFF = "　 ";
/** 編集を始めたときに、最初に選んでおく種類 */
const FIRST_KIND: GroundKindName = "path";

/**
 * 地面の編集の画面まわり。☰ の隣のボタンか、メニューの「地面の編集」で始め、上に出る帯で「道」「川」「消す」を選ぶ。
 * 帯の「四角」を押すと、1 枚ずつの代わりに、角を 2 回タップして四角でまとめて敷く。
 * 帯の「元に戻す」と Ctrl+Z (Mac は Cmd+Z) で、自分の直前の変更を 1 回ずつ戻す。
 * 文章で AI に頼む入力欄は、同じ帯の中にあり、GroundPlanUI が受け持つ。
 * スマホではメニューを出さないので、ボタンだけで始める。
 * メニューの項目とボタンは、今いる部屋の地面を編集できる人にだけ出す (setCanEdit)
 */
export class GroundEditUI {
    private readonly menuItem = document.getElementById("menu-ground-edit");
    private readonly entryButton = document.getElementById("ground-edit-btn");
    private readonly bar = document.getElementById("ground-edit-bar");
    private readonly kindButtons = [...document.querySelectorAll<HTMLButtonElement>("#ground-edit-bar [data-ground-kind]")];
    private readonly closeButton = document.getElementById("ground-edit-close");
    private readonly areaButton = document.getElementById("ground-edit-area");
    private readonly undoButton = document.getElementById("ground-edit-undo") as HTMLButtonElement | null;

    constructor(
        private readonly editor: GroundEditor,
        /** ESC を、編集をやめる前に、ほかの用 (AI の案をやめる) に使ったら true を返す */
        handleEscapeFirst: () => boolean = () => false,
    ) {
        for (const entry of [this.menuItem, this.entryButton]) {
            entry?.addEventListener("click", () => {
                if (editor.isOn) editor.stop();
                else editor.start(FIRST_KIND);
            });
        }
        for (const button of this.kindButtons) {
            button.addEventListener("click", () => editor.start(button.dataset.groundKind as GroundKindName));
        }
        this.closeButton?.addEventListener("click", () => editor.stop());
        this.areaButton?.addEventListener("click", () => editor.setAreaMode(!editor.isAreaMode));
        this.undoButton?.addEventListener("click", () => editor.undo());
        window.addEventListener("keydown", (e) => {
            if (!editor.isOn || !isUndoKey(e) || isTyping(e.target)) return;
            e.preventDefault(); // ブラウザの「元に戻す」(閉じた入力欄の文字が戻る) を止める
            // 押しっぱなしで続けて届く分は戻さない。やり直しがないので、1 回のつもりが全部戻ると、取り返せない
            if (!e.repeat) editor.undo();
        });
        window.addEventListener("keyup", (e) => {
            // 四角の角を決めた後なら、その角だけを取り消す。もう一度押すと、編集をやめる
            if (e.key === "Escape" && !handleEscapeFirst() && !editor.cancelArea()) editor.stop();
        });
        editor.listen((kind) => this.show(kind));
        this.show(editor.currentKind);
    }

    /** 今いる部屋の地面を編集できるかが変わった。できなくなったら、編集をやめる */
    setCanEdit(canEdit: boolean): void {
        for (const entry of [this.menuItem, this.entryButton]) {
            if (entry) entry.style.display = canEdit ? "" : "none";
        }
        if (!canEdit) this.editor.stop();
    }

    private show(kind: GroundKindName | null): void {
        if (this.menuItem) this.menuItem.textContent = (kind === null ? MENU_OFF : MENU_ON) + t("menu.groundEdit");
        if (this.entryButton) {
            this.entryButton.title = this.entryButton.ariaLabel = t("menu.groundEdit");
            this.entryButton.ariaPressed = String(kind !== null);
            this.entryButton.classList.toggle("selected", kind !== null);
        }
        if (this.bar) this.bar.style.display = kind === null ? "none" : "flex";
        if (this.closeButton) this.closeButton.title = this.closeButton.ariaLabel = t("ground.edit_close"); // 言語を切り替えた後にも合うよう、出すたびに入れる
        if (this.areaButton) {
            this.areaButton.title = this.areaButton.ariaLabel = t("ground.area");
            this.areaButton.classList.toggle("selected", this.editor.isAreaMode);
        }
        if (this.undoButton) {
            this.undoButton.title = this.undoButton.ariaLabel = t("ground.undo");
            this.undoButton.disabled = !this.editor.canUndo;
        }
        for (const button of this.kindButtons) button.classList.toggle("selected", button.dataset.groundKind === kind);
    }
}

/** Ctrl+Z か Cmd+Z (Shift を足した「やり直し」は除く) */
function isUndoKey(e: KeyboardEvent): boolean {
    return (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z";
}

/** 文字を入力する所にいるか。そこでは、入力欄の「元に戻す」に任せる */
function isTyping(target: EventTarget | null): boolean {
    const { tagName, isContentEditable } = (target ?? {}) as Partial<HTMLElement>;
    return tagName === "INPUT" || tagName === "TEXTAREA" || isContentEditable === true;
}
