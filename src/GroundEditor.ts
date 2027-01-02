import { Color3, MeshBuilder, StandardMaterial, type Mesh, type Scene } from "@babylonjs/core";
import { GROUND_KIND_COLORS } from "./GroundPlanPreview";
import { GROUND_FILL_MAX_TILES, type GroundKindName, type TilePosition } from "./GroundTiles";

/** 敷く物ごとの、枠の色。AI の案の下見と同じ色にする */
const CURSOR_COLORS = GROUND_KIND_COLORS;
/** 四角が広すぎて敷けないときの、枠の色 */
const TOO_LARGE_COLOR = "#303030";
const CURSOR_ALPHA = 0.45;

/**
 * 地面の編集モード。道・川・消すのどれかを選んでいる間、マウスの下のタイルに枠を出し、タップした所を変える。
 * 1 枚ずつ敷くほかに、向かい合う角を 2 回タップして、四角でまとめて敷ける (setAreaMode)。
 * ドラッグを使わないので、視点を回す操作とぶつからず、タッチの画面でも同じ操作になる。
 * 敷いた分は、新しい変更から 1 回ずつ元に戻せる (undo)。戻せる変更を覚えているのはサーバーで、ここは、あるかどうかだけを持つ。
 * 実際に変えるのはサーバーで、変わったタイルは差分 (GroundPatch) で届く。ここでは地面を書き換えない
 */
export class GroundEditor {
    private kind: GroundKindName | null = null;
    private isArea = false;
    /** 四角の 1 つ目の角。決める前は null */
    private anchor: TilePosition | null = null;
    /** 今出している枠が、広すぎて敷けない四角か */
    private isTooLargeShown = false;
    /** 元に戻せる変更があるか */
    private isUndoable = false;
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
        /** from と to を角にした四角の全部を kind に変えるよう、サーバーに頼む */
        private readonly fill: (from: TilePosition, to: TilePosition, kind: GroundKindName) => void = () => {},
        /** 自分の直前の変更を元に戻すよう、サーバーに頼む */
        private readonly undoLast: () => void = () => {},
    ) {}

    /** 選んでいる種類・四角で敷くかどうか・元に戻せるかどうかが変わったら fn を呼ぶ (null は編集の終わり) */
    listen(fn: (kind: GroundKindName | null) => void): void {
        this.listeners.push(fn);
    }

    get isOn(): boolean {
        return this.kind !== null;
    }

    get currentKind(): GroundKindName | null {
        return this.kind;
    }

    /** 四角でまとめて敷くか (false なら 1 枚ずつ) */
    get isAreaMode(): boolean {
        return this.isArea;
    }

    /** 四角の 1 つ目の角。決める前は null */
    get areaAnchor(): TilePosition | null {
        return this.anchor;
    }

    /** 元に戻せる変更があるか (サーバーが答えた結果) */
    get canUndo(): boolean {
        return this.isUndoable;
    }

    /** 元に戻せる変更があるかどうかが分かった。編集していない間も覚えておく */
    setCanUndo(canUndo: boolean): void {
        if (canUndo === this.isUndoable) return;
        this.isUndoable = canUndo;
        this.notify();
    }

    /** 自分の直前の変更を元に戻すよう頼む。編集していない間と、戻せる変更がない間は何もしない */
    undo(): void {
        if (this.kind === null || !this.isUndoable) return;
        this.undoLast();
    }

    /** kind を選んで編集を始める (編集中なら、選び直す)。決めてある角は残す */
    start(kind: GroundKindName): void {
        if (kind === this.kind) return;
        this.kind = kind;
        this.paint();
        this.notify();
    }

    stop(): void {
        if (this.kind === null) return;
        this.kind = null;
        this.anchor = null;
        this.hideCursor();
        this.notify();
    }

    /** 四角で敷くかどうかを切り替える。決めてある角は忘れる。編集をやめても、切り替えは残る */
    setAreaMode(isArea: boolean): void {
        if (isArea === this.isArea) return;
        this.isArea = isArea;
        this.cancelArea();
        this.notify();
    }

    /** 決めてある 1 つ目の角を取り消す。取り消す角がなければ false */
    cancelArea(): boolean {
        if (!this.anchor) return false;
        this.anchor = null;
        this.hideCursor(); // 次にマウスが動いたら、その下に 1 枚分の枠を出す
        return true;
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
        this.showCursor(this.kind === null ? null : this.tileAt(point));
    }

    /**
     * 地面の上の point (マス) をタップした。1 枚ずつなら、そこのタイルを変える。四角なら、1 回目で角を決め、2 回目で敷く。
     * isQuickRepeat は、前のタップのすぐ後に続いたタップ (ダブルタップの 2 回目)
     */
    tap(point: TilePosition | null, isQuickRepeat = false): void {
        const tile = this.kind === null ? null : this.tileAt(point);
        if (!tile || this.kind === null) return;
        if (!this.isArea) {
            this.place(tile.x, tile.z, this.kind);
            return;
        }
        // 角を決めたタップで指がはねて、同じ所を 2 回たたいても、その 1 枚を敷かない (「消す」なら消えてしまう)
        if (this.anchor && isQuickRepeat && tile.x === this.anchor.x && tile.z === this.anchor.z) return;
        if (!this.anchor) {
            this.anchor = tile;
        } else if (!isTooLarge(this.anchor, tile)) {
            this.fill(this.anchor, tile, this.kind);
            this.anchor = null;
        } // 広すぎるときは、角を持ったまま、狭め直すのを待つ
        this.showCursor(tile); // タッチの画面はマウスが動かないので、ここでも枠を出す
    }

    /** 枠を出す。角を決めてあれば、そこから tile までの四角。tile が null (地面の外) なら、決めた角だけ */
    private showCursor(tile: TilePosition | null): void {
        const to = tile ?? this.anchor;
        const tileSize = this.getTileSize();
        if (!to || tileSize === null) {
            this.hideCursor();
            return;
        }
        const from = this.anchor ?? to;
        const cursor = this.getCursor(tileSize);
        const width = Math.abs(to.x - from.x) + 1;
        const depth = Math.abs(to.z - from.z) + 1;
        cursor.position.set((Math.min(from.x, to.x) + width / 2) * tileSize, this.height, (Math.min(from.z, to.z) + depth / 2) * tileSize);
        cursor.scaling.set(width, 1, depth);
        this.isTooLargeShown = isTooLarge(from, to);
        this.paint();
        cursor.setEnabled(true);
    }

    private hideCursor(): void {
        this.cursor?.setEnabled(false);
        this.isTooLargeShown = false;
    }

    /** 枠の色を、選んでいる種類に合わせる。広すぎて敷けない四角を出している間は、別の色にする */
    private paint(): void {
        if (!this.material || this.kind === null) return;
        this.material.emissiveColor = Color3.FromHexString(this.isTooLargeShown ? TOO_LARGE_COLOR : CURSOR_COLORS[this.kind]);
    }

    private notify(): void {
        for (const fn of this.listeners) fn(this.kind);
    }

    /** タイル 1 枚分の、半透明の枠。四角は、これを引き伸ばして見せる。タイルの大きさが変わったら作り直す */
    private getCursor(tileSize: number): Mesh {
        if (this.cursor && this.cursor.metadata === tileSize) return this.cursor;
        this.cursor?.dispose();
        if (!this.material) {
            this.material = new StandardMaterial("groundEditCursor", this.scene);
            this.material.disableLighting = true;
            this.material.alpha = CURSOR_ALPHA;
        }
        this.cursor = MeshBuilder.CreateGround("groundEditCursor", { width: tileSize, height: tileSize }, this.scene);
        this.cursor.metadata = tileSize;
        this.cursor.material = this.material;
        this.cursor.isPickable = false; // 下の地面のクリックを邪魔しない
        return this.cursor;
    }
}

/** from と to を角にした四角が、1 回で敷ける枚数を超えるか */
function isTooLarge(from: TilePosition, to: TilePosition): boolean {
    return (Math.abs(to.x - from.x) + 1) * (Math.abs(to.z - from.z) + 1) > GROUND_FILL_MAX_TILES;
}
