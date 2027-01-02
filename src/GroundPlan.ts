/**
 * 地面の編集の「文章で敷く」の、サーバーとのやり取りの形。
 * 指示の文を planGround RPC に送ると、AI が作った案 (敷くタイルの並び) が、後から OP_GROUND_PLAN で届く。
 * 案は地面を変えない。下見で見せて、「敷く」を押したら、cells を setGroundTiles に送る。
 * サーバーは nakama/go_src/ground_plan.go、設計は docs/design/60-設計-地面の編集.md
 */

/** [x, z, 種類]。種類は GROUND_KIND (0 は「消す」)。setGroundTiles にそのまま送れる */
export type GroundPlanCell = readonly [number, number, number];

/** 案を作れなかった理由 (サーバーの groundPlanFailed など) */
export type GroundPlanError = "failed" | "refused" | "toolarge" | "invalid";

/** サーバーから届く案 (OP_GROUND_PLAN) */
export interface GroundPlan {
    /** planGround の応答の id と同じ番号 */
    id: number;
    cells: readonly GroundPlanCell[];
    /** AI の一言。HTML ではないので、textContent で出す */
    message: string;
    error: GroundPlanError | null;
    /** 部屋の外に出る分を省いた */
    clipped: boolean;
}

/** planGround RPC が断った理由 */
export type GroundPlanRefusal = "disabled" | "google" | "busy" | "daily" | "budget" | "failed";

/** planGround RPC の返事。受け付けたら、案の番号と、今日あと何回頼めるか (分からなければ null) */
export type GroundPlanReply = { ok: true; id: number; left: number | null } | { ok: false; reason: GroundPlanRefusal };

/** 指示の文の長さ (文字)。サーバー (groundPlanMaxTextRunes) と同じ数にする */
export const GROUND_PLAN_MAX_TEXT = 200;
/** 案 1 つのタイルの枚数。setGroundTiles が 1 回で受ける枚数と同じ */
export const GROUND_PLAN_MAX_CELLS = 128;
/** 頼んでから案を待つ時間。サーバーは、AI を 10 秒、費用の保存と部屋への知らせを 5 秒ずつ待つので、その合計にする */
export const GROUND_PLAN_WAIT_MS = 20000;
const MAX_MESSAGE = 200;
/** 種類の番号の上限 (0 消す、1 道、2 川) */
const MAX_KIND = 2;

const PLAN_ERRORS: readonly string[] = ["failed", "refused", "toolarge", "invalid"] satisfies readonly GroundPlanError[];

function isCell(cell: unknown): cell is GroundPlanCell {
    return Array.isArray(cell) && cell.length === 3 && cell.every(Number.isSafeInteger) && cell[2] >= 0 && cell[2] <= MAX_KIND;
}

/** OP_GROUND_PLAN の中身を確かめる。形が違えば null (その案は使わない) */
export function parseGroundPlan(data: unknown): GroundPlan | null {
    const { id, cells, message, error, clipped } = (data ?? {}) as Partial<Record<"id" | "cells" | "message" | "error" | "clipped", unknown>>;
    if (!Number.isSafeInteger(id) || !Array.isArray(cells) || cells.length > GROUND_PLAN_MAX_CELLS || !cells.every(isCell)) return null;
    // 知らない理由は、新しいサーバーが足したものかもしれない。失敗として扱う (文字でない値も)
    const hasError = error !== undefined && error !== null && error !== "" && error !== false;
    const known = hasError ? (typeof error === "string" && PLAN_ERRORS.includes(error) ? error as GroundPlanError : "failed") : null;
    return {
        id: id as number,
        cells: known ? [] : cells,
        message: typeof message === "string" ? [...message].slice(0, MAX_MESSAGE).join("") : "",
        error: known,
        clipped: clipped === true,
    };
}

/** planGround RPC の応答 ({id, left}) を確かめる。番号が読めなければ、失敗として扱う (届いた案と突き合わせられない) */
export function parseGroundPlanAck(data: unknown): GroundPlanReply {
    const { id, left } = (data ?? {}) as Partial<Record<"id" | "left", unknown>>;
    if (!Number.isSafeInteger(id)) return { ok: false, reason: "failed" };
    return { ok: true, id: id as number, left: Number.isInteger(left) && (left as number) >= 0 ? left as number : null };
}

/** サーバーの文 (ground_plan.go の rpcPlanGround) と、断った理由の対応。WebSocket の RPC では、エラーの番号で見分けられない */
const REFUSALS: readonly (readonly [string, GroundPlanRefusal])[] = [
    ["ground ai disabled", "disabled"],
    ["ground ai needs google", "google"],
    ["ground ai busy", "busy"],
    ["ground ai daily limit", "daily"],
    ["ground ai budget", "budget"],
];

/** planGround RPC が断られたときのエラーから、理由を決める */
export function groundPlanRefusal(error: unknown): GroundPlanRefusal {
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message !== "string") return "failed";
    return REFUSALS.find(([text]) => message.includes(text))?.[1] ?? "failed";
}

/**
 * カメラの向き (地面の上の x と z) を、4 方向に丸める。指示の「前」は、アバターの向きではなく、画面の奥にする。
 * 真上から見下ろしていて向きがないときは、北 (入室したときの前)
 */
export function planForward(dx: number, dz: number): readonly [number, number] {
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return [0, -1];
    return Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
}

/** 利用者に見せる一言 (i18n のキー) */
export type GroundPlanNote =
    | "ground.plan_failed" | "ground.plan_refused" | "ground.plan_toolarge" | "ground.plan_invalid"
    | "ground.plan_timeout" | "ground.plan_busy" | "ground.plan_daily" | "ground.plan_budget"
    | "ground.plan_disabled" | "ground.plan_google" | "ground.plan_clipped" | "ground.plan_nothing" | "ground.plan_too_long";

export const PLAN_ERROR_NOTES: Record<GroundPlanError, GroundPlanNote> = {
    failed: "ground.plan_failed",
    refused: "ground.plan_refused",
    toolarge: "ground.plan_toolarge",
    invalid: "ground.plan_invalid",
};

export const PLAN_REFUSAL_NOTES: Record<GroundPlanRefusal, GroundPlanNote> = {
    disabled: "ground.plan_disabled",
    google: "ground.plan_google",
    busy: "ground.plan_busy",
    daily: "ground.plan_daily",
    budget: "ground.plan_budget",
    failed: "ground.plan_failed",
};
