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

/** 掲示板に書く文。改行で行を分けてある */
export function boardText({ text = "" }: SceneryItem): string {
    const key = `board.${text}`;
    return key in ja ? t(key as MessageKey) : text;
}

/** 飾りの名前を、今の言語で返す。見本市の物 (看板と掲示板のほかで text がある) と、名前を決めていない物は、モデルか種類の名前のまま返す */
export function sceneryName({ kind, model, color, text }: SceneryItem): string {
    if (kind !== "sign" && kind !== "board" && text) return text;
    const isPalm = kind === "tree" && model?.startsWith("tree_palm");
    const name = kind === "item" || kind === "kit" || kind === "town" || isPalm ? model ?? kind : kind;
    const key = `scenery.${name === "tree" && color === BLOSSOM_COLOR ? "blossom" : name}`;
    return key in ja ? t(key as MessageKey) : name;
}
