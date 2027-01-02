import type { GroundPlanner } from "./GroundPlanner";
import { t } from "./i18n";

/**
 * 地面の編集の「文章で敷く」の画面まわり。地面の編集の帯の中に、入力欄と「頼む」を出す。
 * 案が届くと、地面に下見が出て (GroundPlanPreview)、帯に AI の一言と「敷く」「やめる」が出る。
 * 入力欄は、今いる部屋で AI に頼める人にだけ出す (setCanPlan)。進み具合は GroundPlanner が持つ
 */
export class GroundPlanUI {
    private readonly row = document.getElementById("ground-plan-row");
    private readonly input = document.getElementById("ground-plan-input") as HTMLInputElement | null;
    private readonly sendButton = document.getElementById("ground-plan-send") as HTMLButtonElement | null;
    private readonly status = document.getElementById("ground-plan-status");
    private readonly text = document.getElementById("ground-plan-text");
    private readonly layButton = document.getElementById("ground-plan-lay");
    private readonly discardButton = document.getElementById("ground-plan-discard");
    private canPlan = false;
    private wasPreview = false;
    /** 入力欄で最後に押したキーが、日本語の変換の途中のものか */
    private wasComposingKey = false;

    constructor(private readonly planner: GroundPlanner) {
        this.sendButton?.addEventListener("click", () => this.send());
        this.input?.addEventListener("keydown", (e) => {
            // 日本語の変換を決める Enter では送らない
            this.wasComposingKey = e.isComposing || e.keyCode === 229;
            if (e.key !== "Enter" || this.wasComposingKey) return;
            e.preventDefault();
            this.send();
        });
        this.input?.addEventListener("blur", () => { this.wasComposingKey = false; });
        this.layButton?.addEventListener("click", () => planner.confirm());
        this.discardButton?.addEventListener("click", () => planner.discard());
        planner.listen(() => this.show());
        this.show();
    }

    /** 今いる部屋で、AI に頼めるかが変わった */
    setCanPlan(canPlan: boolean): void {
        this.canPlan = canPlan;
        this.show();
    }

    /** 言語が切り替わった。出している文を入れ直す */
    refresh(): void {
        this.show();
    }

    /** ESC が押された。待っている案・下見・出している文をやめるか、入力欄から出たら true (地面の編集は続ける) */
    handleEscape(): boolean {
        // 日本語の変換を取り消す ESC は、変換だけを取り消す (下見を消したり、入力欄から出たりしない)
        if (this.wasComposingKey) {
            this.wasComposingKey = false;
            return true;
        }
        if (this.planner.discard()) return true;
        if (this.input && document.activeElement === this.input) {
            this.input.blur();
            return true;
        }
        return false;
    }

    private send(): void {
        if (this.input) this.planner.ask(this.input.value);
    }

    private show(): void {
        const { phase, message, note, cellCount } = this.planner;
        for (const el of [this.row, this.status]) {
            if (el) el.style.display = this.canPlan ? "flex" : "none";
        }
        const isWaiting = phase === "waiting";
        if (this.input) {
            this.input.placeholder = t("ground.plan_placeholder"); // 言語を切り替えた後にも合うよう、出すたびに入れる
            this.input.ariaLabel = t("ground.plan_placeholder");
            this.input.readOnly = isWaiting;
            // 案が届いて下見になったら、送った文を消す。作れなかったときは、直して送り直せるよう残す
            if (phase === "preview" && !this.wasPreview) this.input.value = "";
        }
        this.wasPreview = phase === "preview";
        if (this.sendButton) {
            this.sendButton.textContent = t("ground.plan_send");
            this.sendButton.disabled = isWaiting;
        }
        if (this.text) {
            const said = isWaiting ? t("ground.plan_waiting") : [message, note ? t(note) : ""].filter((part) => part !== "").join(" ");
            // 何も出す物がない間は、文が外部の AI に送られることを書いておく。AI の一言は HTML ではないので、textContent で出す
            this.text.textContent = said === "" ? t("ground.plan_notice") : said;
            this.text.classList.toggle("dim", said === "");
        }
        if (this.layButton) {
            this.layButton.textContent = `${t("ground.plan_lay")} (${cellCount})`;
            this.layButton.style.display = phase === "preview" ? "" : "none";
        }
        if (this.discardButton) {
            // 待っている間と下見の間は「やめる」。出ている一言を消すだけのときは「閉じる」(タッチの画面には ESC がない)
            const hasSaid = message !== "" || note !== null;
            this.discardButton.textContent = t(phase === "idle" ? "ground.plan_close" : "ground.plan_discard");
            this.discardButton.style.display = phase === "idle" && !hasSaid ? "none" : "";
        }
    }
}
