/** 棒に出す割合 (0〜1)。mp が null なら、MP の棒を出さない */
export interface BarLevels {
    readonly hp: number;
    readonly mp: number | null;
}

/** 1 本の棒の状態。target へ向けて shown を動かす */
export interface BarState {
    readonly target: BarLevels;
    readonly shown: BarLevels;
    /** 倒れた。HP の棒を空にしてから、target へ戻す */
    readonly isDying: boolean;
    /** この時刻 (ms) までは、棒を動かさない */
    readonly holdUntil: number;
    /** 満タンに戻っても、この時刻 (ms) までは出しておく */
    readonly lingerUntil: number;
}

/** 棒が伸び縮みする速さ (1 秒に動く割合) */
const SPEED = 0.8;
/** 倒れたとき、空の棒を見せておく時間 */
export const EMPTY_HOLD_MS = 600;
/** 満タンに戻ってから、棒を消すまでの時間 */
export const LINGER_MS = 3000;

/** 何も届いていない人は満タン */
export const fullState = (hasMp: boolean): BarState => {
    const full = { hp: 1, mp: hasMp ? 1 : null };
    return { target: full, shown: full, isDying: false, holdUntil: 0, lingerUntil: 0 };
};

/** 新しい値が届いた。プレイヤーの hp が 0 なら、倒れて満タンに戻ったところ (サーバーは続けて満タンの値を送らない) */
export function aimAt(state: BarState, { hp, mp }: BarLevels): BarState {
    if (hp <= 0) return { ...state, target: { hp: 1, mp: mp === null ? null : 1 }, isDying: true };
    return { ...state, target: { hp, mp } };
}

const isFull = ({ hp, mp }: BarLevels): boolean => hp >= 1 && (mp === null || mp >= 1);

const toward = (from: number, to: number, step: number): number =>
    from < to ? Math.min(to, from + step) : Math.max(to, from - step);

/** dtSec 秒だけ進める */
export function stepBar(state: BarState, dtSec: number, now: number): BarState {
    const { target, shown, isDying } = state;
    if (isFull(target) && isFull(shown) && !isDying) return state;
    if (now < state.holdUntil) return state;
    const step = SPEED * dtSec;
    const next: BarLevels = {
        hp: toward(shown.hp, isDying ? 0 : target.hp, step),
        mp: target.mp === null ? null : toward(shown.mp ?? target.mp, target.mp, step),
    };
    const isEmptied = isDying && next.hp <= 0;
    return {
        ...state,
        shown: next,
        isDying: isDying && !isEmptied,
        holdUntil: isEmptied ? now + EMPTY_HOLD_MS : state.holdUntil,
        lingerUntil: now + LINGER_MS,
    };
}

/** 減っているか、満タンに戻ったばかりか */
export function isWorn(state: BarState, now: number): boolean {
    return state.isDying || !isFull(state.target) || !isFull(state.shown) || now < state.lingerUntil;
}
