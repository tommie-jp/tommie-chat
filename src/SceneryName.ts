import { t, type MessageKey } from "./i18n";
import { ja } from "./i18n/ja";
import type { SceneryItem } from "./ScenerySystem";

/** 桜の木の色。サーバーの blossomColor と同じ */
const BLOSSOM_COLOR = "#f4a6c0";

/** 飾りの名前を、今の言語で返す。Nature Kit の見本市の物 (text がある) と、名前を決めていない物は、モデルか種類の名前のまま返す */
export function sceneryName({ kind, model, color, text }: SceneryItem): string {
    if (kind === "kit" && text) return text;
    const name = kind === "item" || kind === "kit" ? model ?? kind : kind;
    const key = `scenery.${name === "tree" && color === BLOSSOM_COLOR ? "blossom" : name}`;
    return key in ja ? t(key as MessageKey) : name;
}
