import { Color3, MeshBuilder, StandardMaterial, type Mesh, type Scene } from "@babylonjs/core";
import type { GroundKindName, TilePosition } from "./GroundTiles";

/** 敷く物ごとの、枠の色 */
const CURSOR_COLORS: Record<GroundKindName, string> = { path: "#c8923c", river: "#3c9be0", erase: "#e0503c" };
const CURSOR_ALPHA = 0.45;

/**
 * 地面の編集モード。道・川・消すのどれかを選んでいる間、マウスの下のタイル 1 枚分に枠を出し、タップした所を変える。
 * 実際に変えるのはサーバーで、変わったタイルは差分 (GroundPatch) で届く。ここでは地面を書き換えない
 */
export class GroundEditor {
    private kind: GroundKindName | null = null;
    private cursor: Mesh | null = null;
    private material: StandardMaterial | null = null;
    private readonly listeners: ((kind: GroundKindName | null) => void)[] = [];

    constructor(
        private readonly scene: Scene,
        /** 枠の高さ。地面のタイルより上にする */
        private readonly height: number,
        /** タイル 1 枚の辺の長さ (マス)。地面を読み込めるまでは null */
        private readonly getTileSize: () => number | null,
        /** 部屋の一辺の長さ (マス) */
        private readonly getRoomSize: () => number,
        /** タイル (x, z) を kind に変えるよう、サーバーに頼む */
        private readonly place: (x: number, z: number, kind: GroundKindName) => void,
    ) {}

    /** 選んでいる種類が変わったら fn を呼ぶ (null は編集の終わり) */
    listen(fn: (kind: GroundKindName | null) => void): void {
        this.listeners.push(fn);
    }

    get isOn(): boolean {
        return this.kind !== null;
    }

    get currentKind(): GroundKindName | null {
        return this.kind;
    }

    /** kind を選んで編集を始める (編集中なら、選び直す) */
    start(kind: GroundKindName): void {
        if (kind === this.kind) return;
        this.kind = kind;
        if (this.material) this.material.emissiveColor = Color3.FromHexString(CURSOR_COLORS[kind]);
        for (const fn of this.listeners) fn(kind);
    }

    stop(): void {
        if (this.kind === null) return;
        this.kind = null;
        this.cursor?.setEnabled(false);
        for (const fn of this.listeners) fn(null);
    }

    /** 地面の上の点 (マス) が入るタイル。部屋の外と、地面を読み込む前は null */
    tileAt(point: TilePosition | null): TilePosition | null {
        const tileSize = this.getTileSize();
        if (!point || tileSize === null) return null;
        const tile = { x: Math.floor(point.x / tileSize), z: Math.floor(point.z / tileSize) };
        const edge = this.getRoomSize() / 2 / tileSize;
        return tile.x >= -edge && tile.x < edge && tile.z >= -edge && tile.z < edge ? tile : null;
    }

    /** マウスが地面の上の point (マス) に来た。null なら地面の外 */
    hover(point: TilePosition | null): void {
        const tile = this.kind === null ? null : this.tileAt(point);
        const tileSize = this.getTileSize();
        if (!tile || tileSize === null) {
            this.cursor?.setEnabled(false);
            return;
        }
        const cursor = this.getCursor(tileSize);
        cursor.position.set((tile.x + 0.5) * tileSize, this.height, (tile.z + 0.5) * tileSize);
        cursor.setEnabled(true);
    }

    /** 地面の上の point (マス) をタップした。そこのタイルを、選んでいる種類に変える */
    tap(point: TilePosition | null): void {
        const tile = this.kind === null ? null : this.tileAt(point);
        if (tile && this.kind !== null) this.place(tile.x, tile.z, this.kind);
    }

    /** タイル 1 枚分の、半透明の枠。タイルの大きさが変わったら作り直す */
    private getCursor(tileSize: number): Mesh {
        if (this.cursor && this.cursor.metadata === tileSize) return this.cursor;
        this.cursor?.dispose();
        if (!this.material) {
            this.material = new StandardMaterial("groundEditCursor", this.scene);
            this.material.disableLighting = true;
            this.material.alpha = CURSOR_ALPHA;
            this.material.emissiveColor = Color3.FromHexString(CURSOR_COLORS[this.kind ?? "path"]);
        }
        this.cursor = MeshBuilder.CreateGround("groundEditCursor", { width: tileSize, height: tileSize }, this.scene);
        this.cursor.metadata = tileSize;
        this.cursor.material = this.material;
        this.cursor.isPickable = false; // 下の地面のクリックを邪魔しない
        return this.cursor;
    }
}
