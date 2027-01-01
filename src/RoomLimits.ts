import { t } from "./i18n";

/** 自分が部屋を作るときの上限 (サーバーの getRoomLimits の応答) */
export interface RoomLimits {
    /** 持てる部屋の数。0 は上限なし */
    maxRooms: number;
    /** 作れる部屋の一辺 (チャンク) */
    maxSize: number;
    /** 一般の人 (端末認証だけ) か。Google で認証すると、上限が上がる */
    isGuest: boolean;
}

/** 部屋の一辺の下限 (チャンク)。サーバー (room_limit.go の roomSizeMin) と同じ */
export const ROOM_SIZE_MIN = 2;
/** 上限をサーバーから聞けなかったときに、選ばせる一辺の上限。一般の人の上限と同じ (超える大きさは、サーバーが断る) */
export const ROOM_SIZE_FALLBACK_MAX = 8;

/** getRoomLimits の応答を確かめる。形が違えば null */
export function parseRoomLimits(data: unknown): RoomLimits | null {
    const { maxRooms, maxSize, isGuest } = (data ?? {}) as Partial<Record<keyof RoomLimits, unknown>>;
    if (!Number.isInteger(maxRooms) || (maxRooms as number) < 0) return null;
    if (!Number.isInteger(maxSize) || (maxSize as number) < ROOM_SIZE_MIN) return null;
    if (typeof isGuest !== "boolean") return null;
    return { maxRooms: maxRooms as number, maxSize: maxSize as number, isGuest };
}

/**
 * 部屋を作れなかったときに、画面に出す文。サーバーが断った理由を、エラーの文から見分ける。
 * 文は、サーバー (nakama/go_src/room_limit.go の addRoom と、main.go の rpcCreateRoom) と合わせる。
 * 一般の人が上限に当たったときは、Google で認証すれば上限が上がることを添える
 */
export function roomCreateFailureText(error: unknown, isGuest: boolean): string {
    const raw = (error as { message?: unknown } | null)?.message;
    const message = typeof raw === "string" ? raw : "";
    const hint = isGuest ? t("room.create_guest_hint") : "";
    const perUser = /^room limit per user: (\d+)$/.exec(message);
    if (perUser) return t("room.create_user_limit").replace("{n}", perUser[1]) + hint;
    const size = /^room size limit: (\d+)$/.exec(message);
    if (size) return t("room.create_size_limit").replace("{n}", size[1]) + hint;
    if (/^room limit: \d+$/.test(message)) return t("room.create_server_limit") + hint;
    if (message === "rate limit exceeded") return t("room.create_rate_limit");
    return t("room.create_failed");
}
