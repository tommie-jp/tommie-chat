/** 自分の HP と MP */
export interface Vitals {
    hp: number;
    mp: number;
}

/** これ以下なら、HP を赤くする */
const LOW_HP = 30;

export function parseVitals(data: unknown): Vitals | null {
    const { hp, mp } = (data ?? {}) as Partial<Vitals>;
    return Number.isSafeInteger(hp) && Number.isSafeInteger(mp) ? { hp: hp as number, mp: mp as number } : null;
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
