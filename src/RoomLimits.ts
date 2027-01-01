import { t } from "./i18n";

/**
 * 部屋を作れなかったときに、画面に出す文。サーバーが断った理由を、エラーの文から見分ける。
 * 文は、サーバー (nakama/go_src/room_limit.go の addRoom) と合わせる
 */
export function roomCreateFailureText(error: unknown): string {
    const raw = (error as { message?: unknown } | null)?.message;
    const message = typeof raw === "string" ? raw : "";
    const perUser = /^room limit per user: (\d+)$/.exec(message);
    if (perUser) return t("room.create_user_limit").replace("{n}", perUser[1]);
    if (/^room limit: \d+$/.test(message)) return t("room.create_server_limit");
    if (message === "rate limit exceeded") return t("room.create_rate_limit");
    return t("room.create_failed");
}
