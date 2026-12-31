import { resolveAvatarUrl } from "./utils";

/** サーバーが置く AI の NPC (nakama/go_src/npc_ai.go の npcDef) */
export interface AiNpc {
    id: string;
    name: string;
    x: number;
    z: number;
    /** 発言が NPC に届く距離 */
    radius: number;
    textureUrl: string;
    charCol: number;
    charRow: number;
}

/** 名前の後ろに付ける、AI だと分かる印 */
export const AI_NPC_SUFFIX = " [AI]";

/** SpriteAvatarSystem のうち、ここで使う部分 */
interface AvatarRenderer {
    createAvatar(id: string, sheetUrl: string, charCol: number, charRow: number, x: number, z: number, name: string): Promise<unknown>;
    dispose(id: string): void;
    has(id: string): boolean;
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
    return list.filter(isNpc).map(n => ({ ...n, textureUrl: resolveAvatarUrl(n.textureUrl) }));
}

/**
 * AI の NPC の表示。位置はサーバーが決めるので、全員に同じ場所で見える。
 * 返事は通常のチャット (OP_CHAT) で届き、吹き出しは speeches に登録した関数で出す。
 */
export class AiNpcSystem {
    private npcs: AiNpc[] = [];
    private loadSeq = 0;
    private creating: Promise<unknown> = Promise.resolve();
    private readonly notified = new Set<string>();

    constructor(
        private readonly avatars: AvatarRenderer,
        private readonly speeches: Map<string, (text: string) => void>,
        private readonly fetchNpcs: (worldId: number) => Promise<AiNpc[]>,
        private readonly onNear: (npc: AiNpc) => void,
    ) {}

    /** 部屋の NPC を読み込んで表示する。入室・再ログイン・部屋の移動のたびに呼ぶ */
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
            await this.avatars.createAvatar(n.id, n.textureUrl, n.charCol, n.charRow, n.x, n.z, n.name + AI_NPC_SUFFIX);
            if (seq !== this.loadSeq) return;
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
    }

    /** 毎フレーム呼ぶ。カメラに合わせて向きを直し、初めて近づいたら知らせる */
    update(camAlpha: number, playerX: number, playerZ: number): void {
        for (const n of this.npcs) {
            if (this.avatars.has(n.id)) this.avatars.updateAnimation(n.id, camAlpha);
            if (!this.notified.has(n.id) && Math.hypot(playerX - n.x, playerZ - n.z) <= n.radius) {
                this.notified.add(n.id);
                this.onNear(n);
            }
        }
    }
}
