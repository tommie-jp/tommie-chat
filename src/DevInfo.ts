import type { AiNpc } from "./AiNpcSystem";
import { t } from "./i18n";
import { sceneryName } from "./SceneryName";
import type { SceneryItem } from "./ScenerySystem";
import type { TreasureInfo } from "./TreasureChest";
import type { ZombieInfo } from "./ZombieSystem";
import { formatLoginTime, formatNumber, loginTimeTitle } from "./utils";

/** 開発者モードで、マウスを載せた物の情報として出す 1 行 */
export type InfoRow = readonly [label: string, value: string];

interface Point { x: number; z: number }

/** プレイヤーリストの 1 行分の値 */
export interface PlayerInfo {
    username: string;
    displayName: string;
    userId: string;
    sessionId: string;
    channel: string;
    matchId: string;
    roomName: string;
    /** UTC の ISO 8601。まだ届いていなければ空 */
    loginTime: string;
}

/** 位置。かっこの中は、画面の座標表示と同じ数え方 */
function positionRow({ x, z }: Point, worldSize: number): InfoRow {
    const onScreen = [x, z].map((v) => Math.round(v) + worldSize / 2).join(", ");
    return [t("dev.position"), `${x.toFixed(2)}, ${z.toFixed(2)} (${onScreen})`];
}

/** ログインしてからの時間。"1:02:03" の形。端末の時計が遅れていても、負にはしない */
export function formatElapsed(iso: string, now: number = Date.now()): string {
    const since = Date.parse(iso);
    if (Number.isNaN(since)) return "-";
    const sec = Math.max(0, Math.floor((now - since) / 1000));
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${Math.floor(sec / 3600)}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`;
}

/** プレイヤー。プレイヤーリストの項目をすべて、省かずに出す */
export function playerRows(player: PlayerInfo, at: Point, worldSize: number): InfoRow[] {
    return [
        [t("dev.kind"), t("dev.kind.player")],
        [t("userlist.th.user"), player.username],
        [t("userlist.th.dname"), player.displayName],
        [t("userlist.th.uuid"), player.userId],
        ["SessionID", player.sessionId],
        [t("userlist.th.channel"), player.channel],
        ["MatchID", player.matchId || "-"],
        [t("dev.room"), player.roomName],
        [t("userlist.th.login_elapsed"), formatElapsed(player.loginTime)],
        [loginTimeTitle(t("userlist.th.login_time")), formatLoginTime(player.loginTime)],
        positionRow(at, worldSize),
    ];
}

export function aiNpcRows(npc: AiNpc, at: Point, worldSize: number): InfoRow[] {
    return [
        [t("dev.kind"), t("dev.kind.aiNpc")],
        ["ID", npc.id],
        [t("dev.name"), npc.name],
        [t("dev.callName"), npc.callName],
        positionRow(at, worldSize),
        [t("dev.hearing"), formatNumber(npc.radius, 1)],
        [t("dev.image"), `${npc.textureUrl} [${npc.charCol}, ${npc.charRow}]`],
    ];
}

export function zombieRows({ id, hp, sheetUrl }: ZombieInfo, at: Point, worldSize: number): InfoRow[] {
    return [
        [t("dev.kind"), t("dev.kind.zombie")],
        ["ID", id],
        ["HP", String(hp)],
        positionRow(at, worldSize),
        [t("dev.image"), sheetUrl],
    ];
}

/** デバッグツールで出す NPC など、ID のほかに情報のない物 */
export function otherAvatarRows(id: string, at: Point, worldSize: number): InfoRow[] {
    return [[t("dev.kind"), t("dev.kind.npc")], ["ID", id], positionRow(at, worldSize)];
}

export function treasureRows({ id, x, z, zombie, state }: TreasureInfo, worldSize: number, glbUrl: string): InfoRow[] {
    return [
        [t("dev.kind"), zombie ? t("dev.kind.redChest") : t("treasure.name")],
        ["ID", id],
        [t("dev.state"), state],
        ["GLB", glbUrl],
        positionRow({ x, z }, worldSize),
    ];
}

/**
 * 景色の物。サーバーは ID を付けないので、代わりに、部屋の一覧の何番目かを出す。
 * モデルの名前は、まとめた GLB から選ぶ種類にだけある。GLB は、プログラムで形を作る物 (掲示板) にはない
 */
export function sceneryRows(item: SceneryItem, index: number, count: number, worldSize: number, glbUrl: string | undefined): InfoRow[] {
    const degrees = Math.round(item.rot * 180 / Math.PI);
    return [
        [t("dev.kind"), item.kind],
        [t("dev.name"), sceneryName(item)],
        [t("dev.model"), item.model || "-"],
        ["GLB", glbUrl ?? "-"],
        [t("dev.index"), index < 0 ? "-" : `${index} / ${count}`],
        positionRow(item, worldSize),
        [t("dev.rotation"), `${degrees}°`],
        [t("dev.scale"), item.scale.toFixed(2)],
        [t("dev.color"), item.color],
        ...(item.name ? [[t("dev.textName"), item.name] as const] : []),
        ...(item.text ? [[t("dev.text"), item.text.replace(/\n/g, " / ")] as const] : []),
    ];
}
