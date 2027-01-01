import { t } from "./i18n";
import { showToast } from "./Toast";

/** 版を書いてあるファイル。画面と一緒に配るので、ここの版が新しければ、新しい画面も読み込める */
const VERSION_URL = "/js/app-init.js";
/** どの版のために自動で読み込み直したかを覚える、sessionStorage のキー。古いままのときに繰り返さないため */
const RELOADED_KEY = "reloadedForVersion";
/** タブに戻るたびに確かめすぎないよう、空ける時間 */
const RETURN_INTERVAL_MS = 60_000;
/** お知らせを出しておく時間。答えるまで残るよう、十分に長くする */
const ASK_DURATION_MS = 24 * 60 * 60 * 1000;

export interface VersionCheckDeps {
    /** 今動いている画面の版 */
    current: string;
    /** サーバーが配っている画面の版。読み取れなければ null */
    fetchLatest(): Promise<string | null>;
    /** 開いてから、もう操作したか。分からないときは true */
    isTouched(): boolean;
    reload(): void;
    /** 読み込み直すかを尋ねる */
    ask(): void;
    storage: Pick<Storage, "getItem" | "setItem">;
}

/** app-init.js の中身から「0.1.106#1311」の形の版を取り出す。版がなければ null */
export function parseVersion(source: string): string | null {
    const version = /APP_VERSION\s*=\s*"([^"]+)"/.exec(source)?.[1];
    const counter = /APP_COMMIT_COUNTER\s*=\s*"?(\d+)/.exec(source)?.[1];
    return version && counter ? `${version}#${counter}` : null;
}

/**
 * 今の画面が、サーバーの配っている画面と同じ版かを確かめる。
 * 前の版に戻したときも合わせるよう、新しいかどうかではなく、違うかどうかを見る
 */
export class VersionCheck {
    private askedFor: string | null = null;

    constructor(private readonly deps: VersionCheckDeps) {}

    /** ページを開いたとき。まだ何も操作していなければ、自動で読み込み直す */
    async onOpen(): Promise<void> {
        const latest = await this.findOther();
        if (!latest) return;
        const { storage, isTouched, reload } = this.deps;
        if (isTouched() || storage.getItem(RELOADED_KEY) === latest) {
            this.ask(latest);
            return;
        }
        storage.setItem(RELOADED_KEY, latest);
        reload();
    }

    /** つながり直したときと、タブに戻ったとき。書きかけの文を消さないよう、尋ねるだけにする */
    async onReturn(): Promise<void> {
        const latest = await this.findOther();
        if (latest) this.ask(latest);
    }

    /** 今と違う版が配られていれば、その版。同じか、分からなければ null */
    private async findOther(): Promise<string | null> {
        try {
            const latest = await this.deps.fetchLatest();
            if (!latest) console.warn("VersionCheck: サーバーの画面の版を読み取れません");
            return latest === this.deps.current ? null : latest;
        } catch (e) {
            console.warn("VersionCheck: サーバーの画面の版を確かめられません:", e);
            return null;
        }
    }

    private ask(latest: string): void {
        if (this.askedFor === latest) return;
        this.askedFor = latest;
        this.deps.ask();
    }
}

async function fetchLatest(): Promise<string | null> {
    const response = await fetch(VERSION_URL, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${VERSION_URL}: HTTP ${response.status}`);
    return parseVersion(await response.text());
}

const reload = (): void => location.reload();

let shared: VersionCheck | null = null;

/** 版の確認を始める。ページを開いたときに 1 回呼ぶ */
export function startVersionCheck(current: string): void {
    const check = new VersionCheck({
        current,
        fetchLatest,
        isTouched: () => navigator.userActivation?.hasBeenActive ?? true,
        reload,
        ask: () => showToast({
            text: t("update.available"), yesLabel: t("update.now"), noLabel: t("update.later"), onYes: reload, durationMs: ASK_DURATION_MS,
        }),
        storage: sessionStorage,
    });
    shared = check;
    void check.onOpen();

    let checkedAt = Date.now();
    document.addEventListener("visibilitychange", () => {
        if (document.hidden || Date.now() - checkedAt < RETURN_INTERVAL_MS) return;
        checkedAt = Date.now();
        void check.onReturn();
    });
}

/** サーバーにつながり直したときに呼ぶ。更新のときは必ず切れるので、開いたままの画面も、ここで気づける */
export function recheckVersion(): void {
    void shared?.onReturn();
}
