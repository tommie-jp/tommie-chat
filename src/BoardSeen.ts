import { en } from "./i18n/en";
import { ja } from "./i18n/ja";
import type { SceneryItem } from "./ScenerySystem";

/** 最後に大きく出した掲示板の文を覚えておく、localStorage のキー */
const SEEN_KEY = "seenBoard";

/** 掲示板の文の中身。言語を切り替えただけでは変わらないよう、全部の言語の文をつなぐ */
function contentOf({ text = "" }: SceneryItem): string {
    const key = `board.${text}`;
    return [ja, en].map((messages) => (messages as Record<string, string>)[key] ?? text).join("\n\n");
}

/** この掲示板の文を、このブラウザでまだ大きく出していないか */
export function isBoardNew(board: SceneryItem): boolean {
    return localStorage.getItem(SEEN_KEY) !== contentOf(board);
}

/** この掲示板の文を大きく出したことを覚える */
export function markBoardSeen(board: SceneryItem): void {
    try {
        localStorage.setItem(SEEN_KEY, contentOf(board));
    } catch (e) {
        console.warn("BoardSeen: 見た掲示板を記録できないため、次のログインでもう一度出します:", e);
    }
}
