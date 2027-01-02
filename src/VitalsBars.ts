import { Color3, Mesh, MeshBuilder, StandardMaterial, type Scene } from "@babylonjs/core";
import { aimAt, fullState, isWorn, stepBar, type BarLevels, type BarState } from "./VitalsBarLevels";
import { setThinInstanceCount } from "./ThinInstanceCount";

/** 棒の大きさ (マス) */
const WIDTH = 1.0;
const BORDER = 0.025;
const HP_HEIGHT = 0.08;
const MP_HEIGHT = 0.05;
const GAP = 0.02;
/** 棒を出すとき、名札を上げる高さ */
export const BAR_ROW_HEIGHT = BORDER * 2 + HP_HEIGHT + GAP + MP_HEIGHT + 0.02;
/** 地の板を、棒の奥へ離す距離。同じ奥行きだと、ちらつく */
const PLATE_DEPTH = 0.01;

type Rgb = readonly [number, number, number];
const PLATE_COLOR: Rgb = [0.06, 0.06, 0.1];
const MP_COLOR: Rgb = [0.25, 0.55, 1];
/** HP が max 以下のときの色。少ない方から順に調べる */
const HP_COLORS: readonly { max: number; color: Rgb }[] = [
    { max: 0.3, color: [1, 0.25, 0.2] },
    { max: 0.6, color: [1, 0.8, 0.15] },
    { max: Infinity, color: [0.25, 0.9, 0.35] },
];

const MATRIX_SIZE = 16;
const COLOR_SIZE = 4;
const INITIAL_CAPACITY = 64;

/** 棒を出す所。(x, y, z) は名札の中心で、画面の上で drop だけ下が、棒の上の端になる */
export interface BarAnchor { x: number; y: number; z: number; drop: number }

/** アバターを表示する側 (SpriteAvatarSystem と NPCSystem) のうち、ここで使う部分 */
export interface BarAvatars {
    readonly ids: Iterable<string>;
    /** いないか、隠れていれば null */
    barAnchorOf(id: string): BarAnchor | null;
    /** 名札の下に、棒の場所を空けるか */
    setBarRow(id: string, isShown: boolean): void;
}

/** カメラの右・上・奥の向き */
interface Axes { right: Rgb; up: Rgb; forward: Rgb }

/**
 * 頭の上の HP と MP の棒。全員の分を 1 つのメッシュの thin instance で描くので、人が増えても描画の回数は増えない。
 * ふだんは減っている人にだけ出し、isAlways なら全員に出す
 */
export class VitalsBars {
    isAlways = false;
    private readonly states = new Map<string, BarState>();
    private readonly mesh: Mesh;
    private matrices = new Float32Array(0);
    private colors = new Float32Array(0);
    private count = 0;

    constructor(private readonly scene: Scene, private readonly sources: readonly BarAvatars[]) {
        const material = new StandardMaterial("vitalsBarMat", scene);
        material.emissiveColor = Color3.White();
        material.disableLighting = true;
        material.backFaceCulling = false;
        this.mesh = MeshBuilder.CreatePlane("vitalsBars", { size: 1 }, scene);
        this.mesh.material = material;
        this.mesh.isPickable = false;
        this.mesh.thinInstanceEnablePicking = false;
        this.mesh.alwaysSelectAsActiveMesh = true;
        this.mesh.doNotSyncBoundingInfo = true;
        this.reserve(INITIAL_CAPACITY);
        setThinInstanceCount(this.mesh, 0);
    }

    /** 値が届いた。アバターがまだいなくてもよい */
    set(id: string, levels: BarLevels): void {
        this.states.set(id, aimAt(this.states.get(id) ?? fullState(levels.mp !== null), levels));
    }

    /** 満タンの扱いに戻す */
    delete(id: string): void {
        this.states.delete(id);
    }

    /** id のほかを、満タンの扱いに戻す。部屋を移ったときに呼ぶ */
    keepOnly(id: string): void {
        for (const other of [...this.states.keys()]) if (other !== id) this.states.delete(other);
    }

    /** 毎フレーム、アバターを動かした後に呼ぶ */
    update(dtSec: number, now: number): void {
        for (const [id, state] of this.states) this.states.set(id, stepBar(state, dtSec, now));
        const axes = this.cameraAxes();
        if (!axes) return;
        this.count = 0;
        for (const avatars of this.sources) {
            for (const id of avatars.ids) {
                const state = this.states.get(id);
                const isShown = this.isAlways || (!!state && isWorn(state, now));
                avatars.setBarRow(id, isShown);
                const anchor = isShown ? avatars.barAnchorOf(id) : null;
                if (anchor) this.addBar(anchor, (state ?? fullState(true)).shown, axes);
            }
        }
        setThinInstanceCount(this.mesh, this.count);
        if (this.count === 0) return;
        this.mesh.thinInstanceBufferUpdated("matrix");
        this.mesh.thinInstanceBufferUpdated("color");
    }

    private cameraAxes(): Axes | null {
        const view = this.scene.activeCamera?.getViewMatrix().m;
        if (!view) return null;
        return { right: [view[0], view[4], view[8]], up: [view[1], view[5], view[9]], forward: [view[2], view[6], view[10]] };
    }

    private addBar(anchor: BarAnchor, { hp, mp }: BarLevels, axes: Axes): void {
        const height = BORDER * 2 + HP_HEIGHT + (mp === null ? 0 : GAP + MP_HEIGHT);
        const { color } = HP_COLORS.find(({ max }) => hp <= max) ?? HP_COLORS[HP_COLORS.length - 1];
        this.addRect(anchor, axes, { top: 0, width: WIDTH + BORDER * 2, height, inset: 0, depth: PLATE_DEPTH }, PLATE_COLOR);
        this.addRect(anchor, axes, { top: BORDER, width: WIDTH * hp, height: HP_HEIGHT, inset: BORDER, depth: 0 }, color);
        if (mp === null) return;
        this.addRect(anchor, axes, { top: BORDER + HP_HEIGHT + GAP, width: WIDTH * mp, height: MP_HEIGHT, inset: BORDER, depth: 0 }, MP_COLOR);
    }

    /** カメラを向いた四角を 1 枚足す。top は棒の上の端から、inset は左の端からの距離 */
    private addRect(
        anchor: BarAnchor, { right, up, forward }: Axes,
        { top, width, height, inset, depth }: { top: number; width: number; height: number; inset: number; depth: number },
        color: Rgb,
    ): void {
        if (width <= 0) return;
        if ((this.count + 1) * MATRIX_SIZE > this.matrices.length) this.reserve(this.count * 2);
        const toRight = -(WIDTH / 2 + BORDER) + inset + width / 2;
        const toUp = -(anchor.drop + top + height / 2);
        const at = (axis: 0 | 1 | 2, origin: number): number => origin + right[axis] * toRight + up[axis] * toUp + forward[axis] * depth;
        this.matrices.set([
            right[0] * width, right[1] * width, right[2] * width, 0,
            up[0] * height, up[1] * height, up[2] * height, 0,
            forward[0], forward[1], forward[2], 0,
            at(0, anchor.x), at(1, anchor.y), at(2, anchor.z), 1,
        ], this.count * MATRIX_SIZE);
        this.colors.set([...color, 1], this.count * COLOR_SIZE);
        this.count++;
    }

    /** capacity 枚分の場所を取り直す。今の中身は残す */
    private reserve(capacity: number): void {
        const matrices = new Float32Array(capacity * MATRIX_SIZE);
        const colors = new Float32Array(capacity * COLOR_SIZE);
        matrices.set(this.matrices);
        colors.set(this.colors);
        this.matrices = matrices;
        this.colors = colors;
        this.mesh.thinInstanceSetBuffer("matrix", matrices, MATRIX_SIZE, false);
        this.mesh.thinInstanceSetBuffer("color", colors, COLOR_SIZE, false);
    }
}
