import { t, type MessageKey } from "./i18n";
import { ja } from "./i18n/ja";
import type { SceneryItem } from "./ScenerySystem";

/** 桜の木の色。サーバーの blossomColor と同じ */
const BLOSSOM_COLOR = "#f4a6c0";

/** 看板や見本市の物に近づいたときに出す文。看板なら今の言語の文、見本ならモデルの名前 */
export function nearbyText({ kind, text = "" }: SceneryItem): string {
    const key = `sign.${text}`;
    return kind === "sign" && key in ja ? t(key as MessageKey) : text;
}

/** 指で操作する端末か。index.html の「操作方法」の切り替えと同じ条件 */
const touchQuery = typeof matchMedia === "function" ? matchMedia("(pointer: coarse) and (min-resolution: 2dppx)") : null;

/** 掲示板の文の、i18n のキー。指で操作する端末向けの文 (.touch) があれば、そちらを使う */
export function boardKey({ name = "" }: SceneryItem): string {
    const key = `board.${name}`;
    const touchKey = `${key}.touch`;
    return touchQuery?.matches && touchKey in ja ? touchKey : key;
}

/** 掲示板に書く文。改行で行を分けてある。名前を知らない掲示板には、サーバーの文を書く */
export function boardText(board: SceneryItem): string {
    const key = boardKey(board);
    return key in ja ? t(key as MessageKey) : board.text ?? "";
}

/** 飾りの名前を、今の言語で返す。見本市の物 (看板と掲示板のほかで text がある) と、名前を決めていない物は、モデルか種類の名前のまま返す */
export function sceneryName({ kind, model, color, text }: SceneryItem): string {
    if (kind !== "sign" && kind !== "board" && text) return text;
    const isPalm = kind === "tree" && model?.startsWith("tree_palm");
    const name = kind === "item" || kind === "kit" || kind === "town" || isPalm ? model ?? kind : kind;
    const key = `scenery.${name === "tree" && color === BLOSSOM_COLOR ? "blossom" : name}`;
    return key in ja ? t(key as MessageKey) : name;
}
