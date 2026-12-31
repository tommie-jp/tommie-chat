/** 正しい所持数 (0 以上の整数) か */
export const isGold = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** 画面右上と名札に出す文 */
export const formatGold = (gold: number): string => `GOLD ${gold}`;

/** getGold RPC の応答から所持数を取り出す。形が違えば null */
export function parseGold(data: unknown): number | null {
    const gold = (data as { gold?: unknown } | null)?.gold;
    return isGold(gold) ? gold : null;
}

/** 画面右上にゴールドの所持数を出す。null なら隠す */
export function showGold(gold: number | null, el: HTMLElement | null = document.getElementById("gold-display")): void {
    if (!el) return;
    el.textContent = gold === null ? "" : formatGold(gold);
    el.hidden = gold === null;
}
