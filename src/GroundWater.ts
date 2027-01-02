import { Texture, VertexData, type Scene, type StandardMaterial } from "@babylonjs/core";
import type { GroundUv } from "./GroundAtlas";
import { createFlatKitMaterial } from "./KitShapes";

/** 水面に貼る絵の 4 コマ (ぴぽやの水)。入手元とライセンスは、同じ場所の water.LICENSE.txt */
export const WATER_URLS: readonly string[] = [0, 1, 2, 3].map((frame) => `/models/pipoya/water_${frame}.png`);
/** 1 コマを出しておく時間 (ミリ秒) */
export const WATER_FRAME_MS = 250;
/** タイル 1 枚に絵を並べる回数。絵は 32px で、草と道の絵はタイル 1 枚が 64px なので、2 回でドットの大きさがそろう */
const WATER_REPEAT = 2;
/** 水面を斜めから見ても、遠くの絵がぼやけにくくする度合い。地面の絵 (GroundTileView.ts の ATLAS_ANISOTROPY) とそろえる */
const WATER_ANISOTROPY = 8;

/** 時刻 now (ミリ秒) に出すコマの番号 */
export function waterFrame(now: number): number {
    return Math.floor(now / WATER_FRAME_MS) % WATER_URLS.length;
}

/** 水の絵の、(x, z) にあたる所。x と z はタイルの枚数で数えた部屋の中の位置。絵を繰り返して貼るので、隣のタイルへ切れ目なく続く。向きは地面の絵と同じ */
export function waterUv(x: number, z: number): GroundUv {
    return [-x * WATER_REPEAT, -z * WATER_REPEAT];
}

/**
 * 1 つにまとめた地面の形から、水の面を抜き出す。3 つの頂点がどれも水 (isWater) の三角形が、水の面。
 * 水の面があれば、残りの三角形 (rest) と、水の面だけの形 (water) を返す。なければ null。
 * 地面の絵は 1 枚に何種類も並べてあって、繰り返して貼れないので、水は別の形にして別の絵を貼る
 */
export function takeWater(
    data: VertexData, tileSize: number, isWater: (vertex: number) => boolean,
): { rest: Uint32Array; water: VertexData } | null {
    const all = data.indices;
    const from = data.positions;
    if (!all || !from) return null;
    const rest: number[] = [];
    const wet: number[] = [];
    for (let i = 0; i < all.length; i += 3) {
        const face = [all[i], all[i + 1], all[i + 2]];
        (face.every(isWater) ? wet : rest).push(...face);
    }
    if (wet.length === 0) return null;
    // 水の面が使う頂点だけを、詰めて並べ直す
    const moved = new Map<number, number>();
    for (const vertex of wet) if (!moved.has(vertex)) moved.set(vertex, moved.size);
    const positions = new Float32Array(moved.size * 3);
    const uvs = new Float32Array(moved.size * 2);
    for (const [vertex, to] of moved) {
        const [x, y, z] = [from[vertex * 3], from[vertex * 3 + 1], from[vertex * 3 + 2]];
        positions.set([x, y, z], to * 3);
        uvs.set(waterUv(x / tileSize, z / tileSize), to * 2);
    }
    const water = new VertexData();
    Object.assign(water, { positions, uvs, indices: Uint32Array.from(wet, (vertex) => moved.get(vertex)!) });
    return { rest: Uint32Array.from(rest), water };
}

/**
 * 水面の絵と材質。絵は 4 コマを順に差し替えて、水が揺れて見えるようにする。
 * 材質は 1 つで、どのチャンクの水も同じ物を使う。動かすのは材質の絵だけで、頂点は書き換えない
 */
export class GroundWater {
    private frames: Texture[] | null = null;
    private loading: Promise<void> | null = null;
    private material: StandardMaterial | null = null;
    private shown = -1;

    constructor(private readonly scene: Scene) {}

    /** 絵を読み終えていて、水面に貼れる */
    get isReady(): boolean {
        return this.frames !== null;
    }

    /** 絵を読み込む。1 枚でも読めなければ、今回は水を頂点の色のままにして、次に呼ばれたときにやり直す */
    load(): Promise<void> {
        if (this.frames) return Promise.resolve();
        this.loading ??= this.loadFrames().finally(() => { this.loading = null; });
        return this.loading;
    }

    /** 水のメッシュに付ける材質。isReady のときだけ呼ぶ */
    getMaterial(): StandardMaterial {
        if (!this.frames) throw new Error("GroundWater: 絵を読み込む前に材質を使おうとしました");
        if (!this.material) {
            this.material = createFlatKitMaterial(this.scene, "groundWater");
            this.show(performance.now());
            this.scene.onBeforeRenderObservable.add(() => this.show(performance.now()));
        }
        return this.material;
    }

    /** 時刻 now のコマを出す。コマが変わるときだけ、材質の絵を差し替える */
    private show(now: number): void {
        const frame = waterFrame(now);
        if (!this.frames || !this.material || frame === this.shown) return;
        this.shown = frame;
        this.material.diffuseTexture = this.frames[frame];
    }

    private async loadFrames(): Promise<void> {
        const results = await Promise.allSettled(WATER_URLS.map((url) => loadFrame(this.scene, url)));
        const frames = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        if (frames.length === results.length) {
            this.frames = frames;
            return;
        }
        for (const frame of frames) frame.dispose();
        const reasons = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
        console.warn("GroundWater: 水の絵を読み込めないため、水面に絵を貼りません:", reasons.join(" / "));
    }
}

/** 水の絵を 1 枚読み込む。読めなければ、理由を付けて失敗する */
async function loadFrame(scene: Scene, url: string): Promise<Texture> {
    let texture!: Texture;
    const error = await new Promise<string | null>((resolve) => {
        texture = new Texture(url, scene, {
            samplingMode: Texture.NEAREST_LINEAR_MIPLINEAR, // 近くではドットをくっきり、遠くではちらつかせない (地面と同じ)
            onLoad: () => resolve(null),
            onError: (message) => resolve(message ?? "理由は分かりません"),
        });
    });
    if (error !== null) {
        texture.dispose(); // 残すと、Babylon.js の代わりの画像が貼られる
        throw new Error(`${url}: ${error}`);
    }
    texture.anisotropicFilteringLevel = WATER_ANISOTROPY;
    return texture;
}
