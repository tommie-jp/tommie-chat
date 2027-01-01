import { en } from "./i18n/en";
import { ja } from "./i18n/ja";
import { boardKey } from "./SceneryName";
import type { SceneryItem } from "./ScenerySystem";

/** 掲示板が 1 枚だけだった頃の、localStorage のキー。見た文をもう一度出さないよう、読むだけ読む */
const OLD_SEEN_KEY = "seenBoard";
/** 最後に大きく出した文を、掲示板ごとに覚えておく、localStorage のキー */
const seenKeyOf = ({ text = "" }: SceneryItem): string => `${OLD_SEEN_KEY}_${text}`;

/** 掲示板の文の中身。言語を切り替えただけでは変わらないよう、全部の言語の文をつなぐ */
function contentOf({ text = "" }: SceneryItem): string {
    const key = boardKey(text);
    return [ja, en].map((messages) => (messages as Record<string, string>)[key] ?? text).join("\n\n");
}

/** この掲示板の文を、このブラウザでまだ大きく出していないか */
export function isBoardNew(board: SceneryItem): boolean {
    return (localStorage.getItem(seenKeyOf(board)) ?? localStorage.getItem(OLD_SEEN_KEY)) !== contentOf(board);
}

/** この掲示板の文を大きく出したことを覚える */
export function markBoardSeen(board: SceneryItem): void {
    try {
        localStorage.setItem(seenKeyOf(board), contentOf(board));
    } catch (e) {
        console.warn("BoardSeen: 見た掲示板を記録できないため、次のログインでもう一度出します:", e);
    }
}
