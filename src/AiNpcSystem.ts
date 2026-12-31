import { resolveAvatarUrl } from "./utils";

/** サーバーが置く AI の NPC (nakama/go_src/npc_defs.go の npcDef) */
export interface AiNpc {
    id: string;
    name: string;
    /** 英語の案内に出す、呼びかけるときの名前 */
    callName: string;
    x: number;
    z: number;
    /** 発言が NPC に届く距離 */
    radius: number;
    textureUrl: string;
    charCol: number;
    charRow: number;
}

/** 名前の後ろに付ける、AI だと分かる印 */
export const AI_NPC_SUFFIX = "[AI]";

/** サーバーが位置を送る間隔 (秒)。npc_move.go の npcMoveStep より少し長くし、次が届く前に止まらないようにする */
const MOVE_INTERVAL_SEC = 0.35;
/** 案内を表示したことを伝えられなかったとき、次に試すまでの時間 (ms) */
const NOTICE_RETRY_MS = 1000;
/** これより離れていたら、歩かせずに移す */
const SNAP_DISTANCE = 6;

interface Walk {
    x: number;
    z: number;
    toX: number;
    toZ: number;
    speed: number;
}

/** SpriteAvatarSystem のうち、ここで使う部分 */
interface AvatarRenderer {
    createAvatar(id: string, sheetUrl: string, charCol: number, charRow: number, x: number, z: number, name: string): Promise<unknown>;
    dispose(id: string): void;
    has(id: string): boolean;
    syncPosition(id: string, x: number, z: number): void;
    updateAnimation(id: string, camAlpha: number): void;
    getSpeechUpdate(id: string): ((text: string) => void) | undefined;
}

/** getNpcs RPC の応答から、使える項目だけを取り出す */
export function parseNpcList(data: unknown): AiNpc[] {
    const list = (data as { npcs?: unknown } | null)?.npcs;
    if (!Array.isArray(list)) return [];
    const isNpc = (n: Partial<AiNpc> | null): n is AiNpc =>
        !!n && typeof n.id === "string" && typeof n.name === "string" &&
        [n.x, n.z, n.radius, n.charCol, n.charRow].every(v => Number.isFinite(v));
    return list.filter(isNpc).map(n => ({
        ...n,
        callName: typeof n.callName === "string" ? n.callName : n.name,
        textureUrl: resolveAvatarUrl(n.textureUrl),
    }));
}

/**
 * AI の NPC の表示。位置はサーバーが決め、歩くたびに moveTo で届くので、全員に同じ動きで見える。
 * 返事は通常のチャット (OP_CHAT) で届き、吹き出しは speeches に登録した関数で出す。
 */
export class AiNpcSystem {
    private npcs: AiNpc[] = [];
    private loadSeq = 0;
    private creating: Promise<unknown> = Promise.resolve();
    private readonly notified = new Set<string>();
    private readonly reported = new Set<string>();
    private readonly walks = new Map<string, Walk>();
    /** 読み込み中に届いた位置。取得した一覧より新しい */
    private readonly latest = new Map<string, { x: number; z: number }>();

    constructor(
        private readonly avatars: AvatarRenderer,
        private readonly speeches: Map<string, (text: string) => void>,
        private readonly fetchNpcs: (worldId: number) => Promise<AiNpc[]>,
        private readonly onNear: (npc: AiNpc) => void,
        /** 案内を表示済みの人が近くに来たことを、接続と NPC ごとに 1 度サーバーへ伝える。伝えられたかを返す */
        private readonly reportNotice: (npcId: string) => Promise<boolean>,
    ) {}

    /** 部屋の NPC を読み込んで表示する。入室・再接続・部屋の移動のたびに呼ぶ */
    async load(worldId: number): Promise<void> {
        this.clear();
        const seq = this.loadSeq;
        const npcs = await this.fetchNpcs(worldId);
        if (seq !== this.loadSeq) return; // 取得中に別の部屋へ移った
        // 作成中に同じ ID を作り直すと無視されて消えたままになるため、前の作成が終わるのを待つ
        await this.creating;
        if (seq !== this.loadSeq) return;
        this.npcs = npcs;
        this.creating = Promise.allSettled(npcs.map(async (n) => {
            const { x, z } = this.latest.get(n.id) ?? n;
            await this.avatars.createAvatar(n.id, n.textureUrl, n.charCol, n.charRow, x, z, n.name + AI_NPC_SUFFIX);
            if (seq !== this.loadSeq) return;
            this.walks.set(n.id, { x, z, toX: x, toZ: z, speed: 0 });
            const at = this.latest.get(n.id); // 作成中に届いた位置
            if (at) this.moveTo(n.id, at.x, at.z);
            const speech = this.avatars.getSpeechUpdate(n.id);
            if (speech) this.speeches.set(n.id, speech);
        }));
        await this.creating;
    }

    clear(): void {
        this.loadSeq++;
        for (const n of this.npcs) {
            this.avatars.dispose(n.id);
            this.speeches.delete(n.id);
        }
        this.npcs = [];
        this.walks.clear();
        this.latest.clear();
        this.reported.clear();
    }

    /** ログアウトのときに呼ぶ。案内を見た記録も消し、次の人に改めて案内を出す */
    reset(): void {
        this.clear();
        this.notified.clear();
    }

    /** サーバーへ伝える。失敗したら少し後にもう一度試せるようにする */
    private async report(id: string): Promise<void> {
        const seq = this.loadSeq;
        this.reported.add(id);
        if (await this.reportNotice(id)) return;
        setTimeout(() => { if (seq === this.loadSeq) this.reported.delete(id); }, NOTICE_RETRY_MS);
    }

    /** サーバーから届いた位置へ歩かせる */
    moveTo(id: string, x: number, z: number): void {
        if (!Number.isFinite(x) || !Number.isFinite(z)) return;
        this.latest.set(id, { x, z });
        const w = this.walks.get(id);
        if (!w) return;
        const dist = Math.hypot(x - w.x, z - w.z);
        this.walks.set(id, dist > SNAP_DISTANCE
            ? { x, z, toX: x, toZ: z, speed: 0 }
            : { ...w, toX: x, toZ: z, speed: dist / MOVE_INTERVAL_SEC });
        if (dist > SNAP_DISTANCE) this.avatars.syncPosition(id, x, z);
    }

    private step(id: string, w: Walk, deltaTime: number): Walk {
        const dx = w.toX - w.x, dz = w.toZ - w.z;
        const dist = Math.hypot(dx, dz);
        if (dist === 0) return w;
        const ratio = Math.min(1, (w.speed * deltaTime) / dist);
        const next = { ...w, x: w.x + dx * ratio, z: w.z + dz * ratio };
        this.avatars.syncPosition(id, next.x, next.z);
        return ratio === 1 ? { ...next, x: w.toX, z: w.toZ } : next;
    }

    /** 毎フレーム呼ぶ。位置と向きを直し、初めて近づいたら知らせる */
    update(deltaTime: number, camAlpha: number, playerX: number, playerZ: number): void {
        for (const n of this.npcs) {
            const walk = this.walks.get(n.id);
            if (!walk) continue; // 作成中
            const at = this.step(n.id, walk, deltaTime);
            this.walks.set(n.id, at);
            if (this.avatars.has(n.id)) this.avatars.updateAnimation(n.id, camAlpha);
            if (Math.hypot(playerX - at.x, playerZ - at.z) > n.radius) continue;
            if (!this.notified.has(n.id)) {
                this.notified.add(n.id);
                this.onNear(n);
            }
            if (!this.reported.has(n.id)) {
                this.report(n.id).catch((e) => console.warn("AiNpcSystem.report:", e));
            }
        }
    }
}
