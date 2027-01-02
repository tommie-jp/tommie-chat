import type { BarLevels } from "./VitalsBarLevels";

/** 自分の HP と MP */
export interface Vitals {
    hp: number;
    mp: number;
}

/** HP と MP の最大値 (nakama/go_src/vitals.go の vitalsMax) */
const VITALS_MAX = 100;

/** これ以下なら、HP を赤くする */
const LOW_HP = 30;

export function parseVitals(data: unknown): Vitals | null {
    const { hp, mp } = (data ?? {}) as Partial<Vitals>;
    return Number.isSafeInteger(hp) && Number.isSafeInteger(mp) ? { hp: hp as number, mp: mp as number } : null;
}

/** ほかの人の HP と MP。hp が 0 なら、倒れて満タンに戻ったところ */
export interface OthersVitals extends Vitals {
    sid: string;
}

/** 届いた一覧から、使える項目だけを取り出す */
export function parseOthersVitals(list: unknown): OthersVitals[] {
    if (!Array.isArray(list)) return [];
    return list.flatMap((item: Partial<OthersVitals> | null) => {
        const vitals = parseVitals(item);
        return vitals && typeof item?.sid === "string" ? [{ sid: item.sid, ...vitals }] : [];
    });
}

/** 頭の上の棒に出す割合 */
export function toBarLevels({ hp, mp }: Vitals): BarLevels {
    return { hp: hp / VITALS_MAX, mp: mp / VITALS_MAX };
}

/** 画面右上に HP と MP を出す。null なら隠す */
export function showVitals(vitals: Vitals | null, doc: Pick<Document, "getElementById"> = document): void {
    const hpEl = doc.getElementById("hp-display");
    const mpEl = doc.getElementById("mp-display");
    if (!hpEl || !mpEl) return;
    hpEl.hidden = mpEl.hidden = vitals === null;
    hpEl.textContent = vitals ? `HP ${vitals.hp}` : "";
    mpEl.textContent = vitals ? `MP ${vitals.mp}` : "";
    hpEl.classList.toggle("low", vitals !== null && vitals.hp <= LOW_HP);
}
