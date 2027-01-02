/**
 * 初めに立つ場所。ログインしたとき・倒れて戻るとき・部屋に入ったときに、原点で重ならないよう、人ごとにずらす。
 *
 * 場所はユーザー ID で決まるので、同じ人はいつも同じ所に立つ。別の人と同じ所になることもある。
 */
export interface SpawnPoint { readonly x: number; readonly z: number }

/** 原点からいちばん遠い場所まで。町の広場は、ここまで物を置かずに空けてある (rpg_map_places.go の rpgTownClear) */
export const SPAWN_RADIUS = 8;

/** ひまわりの種と同じ並び。この角度ずつ回しながら外へ広げると、円の中にむらなく並ぶ */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** 並びの広がり。隣とは、この約 1.5 倍は離れる */
const SPREAD = 0.8;

/**
 * NPC のシロの元の場所 (npc_defs.go) と、そこから空ける距離。
 * シロは 8 マス以内の人に自分から近づくので、立っているだけで話しかけられないように避ける
 */
const SHIRO_HOME: SpawnPoint = { x: 0, z: -10 };
const SHIRO_ROOM = 8.5;

export const SPAWN_POINTS: readonly SpawnPoint[] =
    Array.from({ length: Math.floor((SPAWN_RADIUS / SPREAD) ** 2) }, (_, i) => {
        const radius = SPREAD * Math.sqrt(i + 0.5);
        return { x: radius * Math.cos(i * GOLDEN_ANGLE), z: radius * Math.sin(i * GOLDEN_ANGLE) };
    }).filter(({ x, z }) => Math.hypot(x - SHIRO_HOME.x, z - SHIRO_HOME.z) > SHIRO_ROOM);

/** 文字列を 32 ビットの数にする (FNV-1a) */
const hashOf = (text: string): number =>
    [...text].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5);

export const spawnPointOf = (userId: string): SpawnPoint => SPAWN_POINTS[hashOf(userId) % SPAWN_POINTS.length];
