/** HTML特殊文字をエスケープして XSS を防止する */
export function escapeHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

const HTML_ENTITIES: Record<string, string> = {
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#34;": "\"", "&#39;": "'",
};

/**
 * サーバーがエスケープした文字列 (Go の html.EscapeString) を元に戻す。
 * 戻した文字列を innerHTML に入れるときは、必ず escapeHtml を通すこと。
 */
export function unescapeHtml(s: string): string {
    return s.replace(/&(?:amp|lt|gt|quot|#34|#39);/g, m => HTML_ENTITIES[m]);
}

/** サーバーがエスケープして送る、利用者が付けた名前の項目 */
const NAME_FIELDS = [
    "name", "displayName", "dn", "blackName", "whiteName", "ownerName", "comment",
    "inviterName", "opponentName", "rejecterName",
];

/**
 * 受信したデータの名前を元の文字に戻した写しを返す (中の配列やオブジェクトはたどらない)。
 * 画面では必ず元の文字で持つ。エスケープ済みのまま送り返すと、サーバーでもう一度エスケープされて増えていく。
 */
export function unescapeNames<T extends object>(data: T): T {
    const src = data as Record<string, unknown>;
    const names = NAME_FIELDS.filter(k => typeof src[k] === "string");
    return { ...data, ...Object.fromEntries(names.map(k => [k, unescapeHtml(src[k] as string)])) };
}

/**
 * サーバーから届いたログイン時刻 (UTC の ISO 8601) を、見る人の現地時間で表示する文字列にする。
 * サーバーは UTC、表示は現地時間という決まりは docs/13-時刻の扱い.md を参照。
 */
export function formatLoginTime(iso: string | undefined, now: Date = new Date()): string {
    const date = new Date(iso ?? "");
    if (Number.isNaN(date.getTime())) return "-";
    const time = { hour: "2-digit", minute: "2-digit", second: "2-digit" } as const;
    if (date.toDateString() === now.toDateString()) {
        return "今日 " + date.toLocaleTimeString(undefined, time);
    }
    return date.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", ...time });
}

/** タイムゾーンの略称は、その地域の言語でしか出ないことが多い (JST は日本語、CET はイギリス英語など)。順に試す */
const TIME_ZONE_LOCALES = ["ja-JP", "en-US", "en-GB", "en-AU", "en-IN"];

/** この端末のタイムゾーンの短い名前。JST や EST など。略称がなければ "GMT+9" の形 */
export function localTimeZoneName(timeZone?: string, now: Date = new Date()): string {
    const names = TIME_ZONE_LOCALES.map((locale) =>
        new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).formatToParts(now).find(({ type }) => type === "timeZoneName")?.value ?? "");
    return names.find((name) => /^[A-Z]+$/.test(name)) ?? names[0];
}

/** ログイン時刻の見出し。文の {tz} を、この端末のタイムゾーンに置き換える */
export function loginTimeTitle(title: string): string {
    return title.replace("{tz}", localTimeZoneName());
}

/** サーバーのビルド日時 (UTC の ISO 8601) を、現地時間の "YYYY/MM/DD HH:MM:SS" にする。読めない値はそのまま返す */
export function formatBuildDate(value: string): string {
    const date = new Date(value);
    if (!value.endsWith("Z") || Number.isNaN(date.getTime())) return value.replace(/_/g, " ");
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
        + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** CSS色コードとして安全か検証する（不正な値は空文字を返す） */
export function sanitizeColor(c: string): string {
    return /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : "";
}

/**
 * デフォルトアバターの URL（public/avatars/ 配下、dist/ に同梱配信）。
 * MinIO (/s3/) が落ちていてもフォールバックできるよう静的配信にする。
 * 詳細: docs/07-MinIO-アセットストレージ.md の「判断基準」節
 */
export const DEFAULT_AVATAR_URL = "/avatars/001-pipo-nekonin008.png";

/**
 * アバターテクスチャ URL として有効か判定する（受信値のバリデーション）。
 * サーバ側 sanitizeTextureUrl と同じ許可リスト（/avatars/ と /s3/avatars/）。
 */
export function isAvatarUrl(s: string | undefined | null): s is string {
    return typeof s === "string" && (s.startsWith("/avatars/") || s.startsWith("/s3/avatars/"));
}

/** 受信した textureUrl が不正ならデフォルトに差し替えて返す */
export function resolveAvatarUrl(s: string | undefined | null): string {
    return isAvatarUrl(s) ? s : DEFAULT_AVATAR_URL;
}

/**
 * デフォルトアバター一覧をフェッチする（/avatars/manifest.json、doStatic-set-avatars.sh が生成）。
 * 返り値は `/avatars/NNN-xxx.png` 形式の URL 配列（ファイル名昇順）。
 */
export async function fetchAvatarList(): Promise<string[]> {
    const res = await fetch("/avatars/manifest.json");
    if (!res.ok) throw new Error(`/avatars/manifest.json HTTP ${res.status}`);
    const json = await res.json() as { files?: string[] };
    const files = Array.isArray(json.files) ? json.files : [];
    return files
        .filter(n => typeof n === "string" && /\.(png|jpg|jpeg)$/i.test(n))
        .map(n => "/avatars/" + n);
}

/** 画面に出す数。3 桁ごとに "," を付け、小数点以下を digits 桁にそろえる (座標や ID には使わない) */
export function formatNumber(n: number, digits = 0): string {
    return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
