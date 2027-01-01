import type { GroundEditor } from "./GroundEditor";
import type { GroundKindName } from "./GroundTiles";
import { t } from "./i18n";

/** メニューの項目の頭に付ける印 (ほかの項目と同じ。開いている間は ✓) */
const MENU_ON = "✓ ";
const MENU_OFF = "　 ";
/** 編集を始めたときに、最初に選んでおく種類 */
const FIRST_KIND: GroundKindName = "path";

/**
 * 地面の編集の画面まわり。メニューの「地面の編集」で始め、上に出る帯で「道」「川」「消す」を選ぶ。
 * 帯の「四角」を押すと、1 枚ずつの代わりに、角を 2 回タップして四角でまとめて敷く。
 * スマホではメニューを出さないので、☰ の隣のボタンで始める (PC では CSS で隠す)。
 * メニューの項目とボタンは、今いる部屋の地面を編集できる人にだけ出す (setCanEdit)
 */
export class GroundEditUI {
    private readonly menuItem = document.getElementById("menu-ground-edit");
    private readonly mobileButton = document.getElementById("ground-edit-btn");
    private readonly bar = document.getElementById("ground-edit-bar");
    private readonly kindButtons = [...document.querySelectorAll<HTMLButtonElement>("#ground-edit-bar [data-ground-kind]")];
    private readonly closeButton = document.getElementById("ground-edit-close");
    private readonly areaButton = document.getElementById("ground-edit-area");

    constructor(private readonly editor: GroundEditor) {
        for (const entry of [this.menuItem, this.mobileButton]) {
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
        window.addEventListener("keyup", (e) => {
            // 四角の角を決めた後なら、その角だけを取り消す。もう一度押すと、編集をやめる
            if (e.key === "Escape" && !editor.cancelArea()) editor.stop();
        });
        editor.listen((kind) => this.show(kind));
        this.show(editor.currentKind);
    }

    /** 今いる部屋の地面を編集できるかが変わった。できなくなったら、編集をやめる */
    setCanEdit(canEdit: boolean): void {
        for (const entry of [this.menuItem, this.mobileButton]) {
            if (entry) entry.style.display = canEdit ? "" : "none";
        }
        if (!canEdit) this.editor.stop();
    }

    private show(kind: GroundKindName | null): void {
        if (this.menuItem) this.menuItem.textContent = (kind === null ? MENU_OFF : MENU_ON) + t("menu.groundEdit");
        if (this.mobileButton) {
            this.mobileButton.title = this.mobileButton.ariaLabel = t("menu.groundEdit");
            this.mobileButton.ariaPressed = String(kind !== null);
            this.mobileButton.classList.toggle("selected", kind !== null);
        }
        if (this.bar) this.bar.style.display = kind === null ? "none" : "flex";
        if (this.closeButton) this.closeButton.title = this.closeButton.ariaLabel = t("ground.edit_close"); // 言語を切り替えた後にも合うよう、出すたびに入れる
        if (this.areaButton) {
            this.areaButton.title = this.areaButton.ariaLabel = t("ground.area");
            this.areaButton.classList.toggle("selected", this.editor.isAreaMode);
        }
        for (const button of this.kindButtons) button.classList.toggle("selected", button.dataset.groundKind === kind);
    }
}
