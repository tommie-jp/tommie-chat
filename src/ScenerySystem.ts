import type { Ray } from "@babylonjs/core";
import { nearestHit, type SceneryHit } from "./SceneryPick";

/** 部屋に置く飾り 1 個。置き場所も色もサーバーが決める */
export interface SceneryItem {
    kind: string;
    x: number;
    z: number;
    /** 縦の軸まわりの向き (ラジアン) */
    rot: number;
    /** 元のモデルに対する倍率 */
    scale: number;
    /** 色を変えられる部品 (木なら葉、花なら花びら、焚き火なら炎) の色。#rrggbb */
    color: string;
    /** kind が kit なら Nature Kit の、item なら items.glb の、town なら town.glb の、tile なら ground_tiles.glb の、どのモデルか */
    model?: string;
    /** 近づくと出す文。看板では文の名前、見本市ではモデルの名前。掲示板では、name の文を知らないときに書く文 */
    text?: string;
    /** 掲示板の文の名前 */
    name?: string;
}

/** 1 種類の飾りの表示。set は今ある物をすべて置き換える */
export interface SceneryModelView {
    set(items: readonly SceneryItem[]): unknown;
    /** ray に当たった、いちばん手前の物 */
    pick?(ray: Ray): SceneryHit | null;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseItem(data: unknown): SceneryItem | null {
    const { kind, x, z, rot, scale, color, model, text, name } = (data ?? {}) as Partial<SceneryItem>;
    if (typeof kind !== "string" || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
    if (!isFiniteNumber(x) || !isFiniteNumber(z) || !isFiniteNumber(rot) || !isFiniteNumber(scale) || scale <= 0) return null;
    return {
        kind, x, z, rot, scale, color,
        ...(typeof model === "string" && { model }), ...(typeof text === "string" && { text }), ...(typeof name === "string" && { name }),
    };
}

/** getScenery RPC の応答から飾りを取り出す。形が違う物は除く */
export function parseScenery(data: unknown): SceneryItem[] {
    const items = (data as { items?: unknown } | null)?.items;
    return Array.isArray(items) ? items.map(parseItem).filter((item) => item !== null) : [];
}

/** 飾りを種類ごとに分けて、それぞれの表示に渡す */
export class SceneryKinds implements SceneryModelView {
    constructor(private readonly models: Readonly<Record<string, SceneryModelView>>) {}

    set(items: readonly SceneryItem[]): void {
        for (const [kind, model] of Object.entries(this.models)) model.set(items.filter((item) => item.kind === kind));
        const unknown = new Set(items.map((item) => item.kind).filter((kind) => !(kind in this.models)));
        if (unknown.size > 0) console.warn("SceneryKinds: 知らない種類の飾りは出しません:", [...unknown].join(", "));
    }

    pick(ray: Ray): SceneryHit | null {
        return nearestHit(Object.values(this.models).map((model) => model.pick?.(ray) ?? null));
    }
}

/** 部屋の景色 (木など)。当たり判定のない飾りで、部屋にいる間は変わらない */
export class ScenerySystem {
    /** 表示している部屋 */
    private worldId: number | null = null;
    private loadSeq = 0;
    private items: readonly SceneryItem[] = [];

    constructor(
        private readonly view: SceneryModelView,
        /** 通信に失敗したら null を返す */
        private readonly fetchScenery: (worldId: number) => Promise<SceneryItem[] | null>,
        /** 出す景色が変わるたびに、その全部を渡して呼ぶ (部屋を出たら空)。ミニマップに描くのに使う */
        private readonly onItems: (items: readonly SceneryItem[]) => void = () => {},
    ) {}

    /**
     * 部屋の景色を読み込んで表示する。入室・再接続・部屋の移動のたびに呼ぶ。
     * 同じ部屋なら、出ている景色を消さずに取り直す (通信が切れて出せなかった物は、ここでやり直せる)
     */
    async load(worldId: number): Promise<void> {
        if (worldId !== this.worldId) this.clear();
        this.worldId = worldId;
        const seq = ++this.loadSeq;
        const items = await this.fetchScenery(worldId);
        if (items && seq === this.loadSeq) this.show(items); // 取得中に読み直したり移ったりしたら、古い返事は使わない
    }

    clear(): void {
        this.loadSeq++;
        this.worldId = null;
        this.show([]);
    }

    /** 今の部屋にある、その種類の物を、サーバーの並びのまま返す */
    findAll(kind: string): readonly SceneryItem[] {
        return this.items.filter((item) => item.kind === kind);
    }

    /** 今の部屋の、サーバーの並びのままの一覧 */
    get all(): readonly SceneryItem[] {
        return this.items;
    }

    private show(items: readonly SceneryItem[]): void {
        this.items = items;
        this.view.set(items);
        this.onItems(items);
    }

    /** ray に当たった、いちばん手前の物 */
    pick(ray: Ray): SceneryHit | null {
        return this.view.pick?.(ray) ?? null;
    }
}
