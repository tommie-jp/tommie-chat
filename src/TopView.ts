/**
 * ローポリモデルを真上から見た、小さな絵 (ミニマップ用)。
 * モデル 1 種類につき 1 枚だけ作り、置いてある 1 個ずつは、その絵を向き・大きさ・場所に合わせて写す
 */

/** 頂点の塗り方 */
export const TOP_PAINT = {
    /** 頂点の色のまま */
    plain: 0,
    /** 頂点の色に、置いた物の色を掛ける */
    tinted: 1,
    /** 頂点の色を捨てて、置いた物の色で塗る (木の葉) */
    recolored: 2,
    /** 何も塗らず、下の地面を見せる (タイルの草) */
    hole: 3,
} as const;

/** 上から見た絵にする形。indices の 3 つずつで 1 枚の三角形 */
export interface TopShape {
    positions: ArrayLike<number>;
    indices: ArrayLike<number>;
    /** 頂点ごとの RGBA (0〜1) */
    colors: ArrayLike<number>;
    /** 頂点ごとの塗り方 (TOP_PAINT)。省くと、すべて plain。三角形は、1 つ目の頂点の塗り方で塗る */
    paints?: ArrayLike<number>;
}

/** 形の座標 (倍率 1) での四角 */
export interface TopBounds {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
}

/** モデル 1 種類を真上から見た絵 */
export interface TopSprite extends TopBounds {
    /** 一辺の画素数 */
    cells: number;
    /** 画素 (packRgb の並び)。アルファが 0 は何もない所、254 は置いた物の色を掛ける所 */
    pixels: Uint32Array;
    /** 原点から、いちばん遠い角までの距離 */
    radius: number;
    /** 幅と奥行きの大きいほう */
    size: number;
}

export interface TopViewOptions {
    /** 一辺の画素数 */
    cells?: number;
    /** 絵にする範囲。省くと、形がちょうど収まる範囲 */
    bounds?: TopBounds;
    /** 低い所を暗くする割合 (0〜1)。0 なら、高さで明るさを変えない */
    relief?: number;
}

/** 写す先。部屋を北を上にして 1 マス 1 画素で描いた絵の、一部分 */
export interface MapWindow {
    pixels: Uint32Array;
    width: number;
    height: number;
    /** 左上の画素の、部屋の北西の角から数えた位置 (右へ u、下へ v) */
    u0: number;
    v0: number;
    /** 部屋の一辺の半分 (マス) */
    half: number;
}

/** モデル 1 種類の絵の一辺。絵 1 枚が 1 KB で済み、建物でも形が分かる細かさ */
const SPRITE_CELLS = 16;
/** いちばん低い所を、これだけ暗くする。屋根の棟や木のてっぺんが明るくなり、平らな色の塊に見えない */
const RELIEF = 0.35;
/** 厚みのない形でも、1 画素の幅を 0 にしない */
const MIN_EXTENT = 1e-6;
/** 上から見て面積のない三角形 (縦の壁) */
const MIN_AREA = 1e-10;
/** 三角形どうしの境目の画素を、どちらにも入れる幅 */
const EDGE = 1e-9;
/** 1 マスに広げた細い物を、マスの境目にちょうど置いたときに、ずらす幅 (マス)。計算の誤差で、両隣のどちらの画素にも入らなくなるのを防ぐ */
const THIN_NUDGE = 1e-6;
const ALPHA_PLAIN = 0xff;
const ALPHA_TINTED = 0xfe;
export const WHITE = 0xffffff;

/** ImageData と同じ並び (little-endian の RGBA) の、透けない 1 画素 */
export function packRgb(r: number, g: number, b: number): number {
    return ((ALPHA_PLAIN << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/** 0xrrggbb を、色ごと (0〜255) に分ける */
export function splitRgb(rgb: number): [r: number, g: number, b: number] {
    return [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
}

/** 0xrrggbb を、ImageData と同じ並びの、透けない 1 画素にする */
export function packHex(rgb: number): number {
    return packRgb(...splitRgb(rgb));
}

/** #rrggbb を 0xrrggbb にする。読めなければ白 */
export function parseHexColor(color: string): number {
    return /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : WHITE;
}

function boundsOf(positions: ArrayLike<number>): TopBounds {
    const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (let i = 0; i < positions.length; i += 3) {
        box.minX = Math.min(box.minX, positions[i]);
        box.maxX = Math.max(box.maxX, positions[i]);
        box.minZ = Math.min(box.minZ, positions[i + 2]);
        box.maxZ = Math.max(box.maxZ, positions[i + 2]);
    }
    return positions.length >= 3 ? box : { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
}

function heightsOf(positions: ArrayLike<number>): [min: number, max: number] {
    let [min, max] = [Infinity, -Infinity];
    for (let i = 1; i < positions.length; i += 3) {
        min = Math.min(min, positions[i]);
        max = Math.max(max, positions[i]);
    }
    return [min, max];
}

const toByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value * 255)));

/**
 * 形を真上から見た絵にする。画素のまん中に、いちばん高い面の色を入れる。
 * 三角形ごとに、囲む四角の中の画素だけを調べる
 */
export function rasterizeTopView({ positions, indices, colors, paints }: TopShape, { cells = SPRITE_CELLS, bounds, relief = RELIEF }: TopViewOptions = {}): TopSprite {
    const box = bounds ?? boundsOf(positions);
    const [minY, maxY] = heightsOf(positions);
    const cellX = Math.max(box.maxX - box.minX, MIN_EXTENT) / cells;
    const cellZ = Math.max(box.maxZ - box.minZ, MIN_EXTENT) / cells;
    const pixels = new Uint32Array(cells * cells);
    const tops = new Float32Array(cells * cells).fill(-Infinity);
    const clampCell = (value: number) => Math.max(0, Math.min(cells - 1, value));
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
        const [ax, ay, az] = [positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]];
        const [bx, by, bz] = [positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]];
        const [cx, cy, cz] = [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]];
        const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
        if (Math.abs(area) < MIN_AREA) continue;
        const paint = paints?.[a] ?? TOP_PAINT.plain;
        const fromX = clampCell(Math.ceil((Math.min(ax, bx, cx) - box.minX) / cellX - 0.5));
        const toX = clampCell(Math.floor((Math.max(ax, bx, cx) - box.minX) / cellX - 0.5));
        const fromZ = clampCell(Math.ceil((Math.min(az, bz, cz) - box.minZ) / cellZ - 0.5));
        const toZ = clampCell(Math.floor((Math.max(az, bz, cz) - box.minZ) / cellZ - 0.5));
        for (let iz = fromZ; iz <= toZ; iz++) {
            const pz = box.minZ + (iz + 0.5) * cellZ - az;
            for (let ix = fromX; ix <= toX; ix++) {
                const px = box.minX + (ix + 0.5) * cellX - ax;
                const wb = (px * (cz - az) - pz * (cx - ax)) / area;
                const wc = ((bx - ax) * pz - (bz - az) * px) / area;
                const wa = 1 - wb - wc;
                if (wa < -EDGE || wb < -EDGE || wc < -EDGE) continue;
                const y = wa * ay + wb * by + wc * cy;
                const at = iz * cells + ix;
                if (y <= tops[at]) continue;
                tops[at] = y;
                if (paint === TOP_PAINT.hole) {
                    pixels[at] = 0;
                    continue;
                }
                const shade = maxY > minY ? 1 - relief * (1 - (y - minY) / (maxY - minY)) : 1;
                const mix = (k: number) => (paint === TOP_PAINT.recolored ? 1 : wa * colors[a * 4 + k] + wb * colors[b * 4 + k] + wc * colors[c * 4 + k]) * shade;
                const alpha = paint === TOP_PAINT.plain ? ALPHA_PLAIN : ALPHA_TINTED;
                pixels[at] = ((alpha << 24) | (toByte(mix(2)) << 16) | (toByte(mix(1)) << 8) | toByte(mix(0))) >>> 0;
            }
        }
    }
    return {
        ...box, cells, pixels,
        radius: Math.hypot(Math.max(Math.abs(box.minX), Math.abs(box.maxX)), Math.max(Math.abs(box.minZ), Math.abs(box.maxZ))),
        size: Math.max(box.maxX - box.minX, box.maxZ - box.minZ),
    };
}

/** 1 マスより細い向きを、1 マスの幅に広げるために、絵の両側へ足す幅 (形の座標)。[x の向き, z の向き] */
function thinPads(sprite: TopSprite, scale: number): [x: number, z: number] {
    return [Math.max(0, (1 / scale - (sprite.maxX - sprite.minX)) / 2), Math.max(0, (1 / scale - (sprite.maxZ - sprite.minZ)) / 2)];
}

/** 倍率 scale で置いた物の絵が、置いた場所から届く距離 (マス)。どの向きに置いても、この内に収まる */
export function spriteReach(sprite: TopSprite, scale: number): number {
    const [padX, padZ] = thinPads(sprite, scale);
    return Math.hypot(Math.max(Math.abs(sprite.minX), Math.abs(sprite.maxX)) + padX, Math.max(Math.abs(sprite.minZ), Math.abs(sprite.maxZ)) + padZ) * scale;
}

/**
 * (x, z) に、向き rot・倍率 scale で置いた物の絵を、out に写す。tint は置いた物の色 (0xrrggbb)。
 * out の画素のまん中が、絵のどの画素にあたるかを逆算する。向きと場所の決め方は、NatureKitView の mergeItems と同じ。
 * 1 マスより細い向きは、1 マスの幅に広げて写す。柵や掲示板のように細長い物が、画素のまん中を外れて消えないようにする
 */
export function stampSprite(out: MapWindow, sprite: TopSprite, x: number, z: number, rot: number, scale: number, tint: number = WHITE): void {
    const reach = spriteReach(sprite, scale);
    const [padX, padZ] = thinPads(sprite, scale);
    const centerU = out.half - x;
    const centerV = z + out.half;
    const fromU = Math.max(out.u0, Math.floor(centerU - reach));
    const toU = Math.min(out.u0 + out.width, Math.ceil(centerU + reach));
    const fromV = Math.max(out.v0, Math.floor(centerV - reach));
    const toV = Math.min(out.v0 + out.height, Math.ceil(centerV + reach));
    if (fromU >= toU || fromV >= toV) return;
    const [sin, cos] = [Math.sin(rot) / scale, Math.cos(rot) / scale];
    const { cells, pixels } = sprite;
    const [minX, minZ] = [sprite.minX - padX - (padX > 0 ? THIN_NUDGE / scale : 0), sprite.minZ - padZ - (padZ > 0 ? THIN_NUDGE / scale : 0)];
    const perX = cells / Math.max(sprite.maxX - sprite.minX + padX * 2, MIN_EXTENT);
    const perZ = cells / Math.max(sprite.maxZ - sprite.minZ + padZ * 2, MIN_EXTENT);
    const [tintR, tintG, tintB] = splitRgb(tint);
    for (let v = fromV; v < toV; v++) {
        const dz = v + 0.5 - centerV;
        const row = (v - out.v0) * out.width - out.u0;
        for (let u = fromU; u < toU; u++) {
            const dx = centerU - u - 0.5; // 右へ行くほど x は小さい
            const ix = Math.floor((dx * cos - dz * sin - minX) * perX);
            const iz = Math.floor((dx * sin + dz * cos - minZ) * perZ);
            if (ix < 0 || ix >= cells || iz < 0 || iz >= cells) continue;
            const pixel = pixels[iz * cells + ix];
            if (pixel === 0) continue;
            if (pixel >>> 24 === ALPHA_PLAIN || tint === WHITE) {
                out.pixels[row + u] = (pixel | 0xff000000) >>> 0;
                continue;
            }
            const r = ((pixel & 0xff) * tintR / 255) | 0;
            const g = (((pixel >> 8) & 0xff) * tintG / 255) | 0;
            const b = (((pixel >> 16) & 0xff) * tintB / 255) | 0;
            out.pixels[row + u] = packRgb(r, g, b);
        }
    }
}
