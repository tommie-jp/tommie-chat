/**
 * ミニマップの座標と方位の計算。
 * ゲーム内の方位は、ログイン直後の画面の上 (-z) が北。Babylon は左手系なので、東は -x、西は +x、南は +z
 */

/** 地図に写す範囲。まん中のワールド座標と 1 辺のマス数、描く先の 1 辺のピクセル数 */
export interface MapView {
    readonly centerX: number;
    readonly centerZ: number;
    readonly viewSize: number;
    readonly mapSize: number;
}

/** 地図の上での位置や向き。x は右が +、y は下が + */
export type MapPoint = readonly [x: number, y: number];

/** 方位の文字と、地図の上 (北) から時計回りの角度 */
export const COMPASS = [
    { text: "N", angle: 0 },
    { text: "S", angle: Math.PI },
    { text: "W", angle: -Math.PI / 2 },
    { text: "E", angle: Math.PI / 2 },
] as const;

/** ワールド座標 → 北 (-z) を上にした地図のピクセル */
export function toMapPoint({ centerX, centerZ, viewSize, mapSize }: MapView, x: number, z: number): MapPoint {
    const scale = mapSize / viewSize;
    return [
        Math.floor((centerX + viewSize / 2 - x) * scale),
        Math.floor((z - centerZ + viewSize / 2) * scale),
    ];
}

/** 絵の切り出し方。元の絵の (sx, sy) から幅 sw・高さ sh を、描く先の (dx, dy) に幅 dw・高さ dh で描く */
export interface ImageSlice {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
}

/** 地図に写る範囲を、部屋の北西の角から右へ u、下へ v (マス) で表した四角の左上。+x が左なので、u は x と逆に進む */
export function viewOrigin({ centerX, centerZ, viewSize }: MapView, worldSize: number): MapPoint {
    return [worldSize / 2 - centerX - viewSize / 2, centerZ + worldSize / 2 - viewSize / 2];
}

/**
 * 部屋全体を、北を上にして 1 マス 1 画素で描いた絵 (一辺 worldSize) から、地図に写る所を切り出す。
 * 部屋の外にはみ出す分は切り落とす (はみ出したまま描くと、何も描かないブラウザがある)。部屋が写らなければ null
 */
export function worldImageSlice(view: MapView, worldSize: number): ImageSlice | null {
    const [u0, v0] = viewOrigin(view, worldSize);
    const [sx, sy] = [Math.max(0, u0), Math.max(0, v0)];
    const [sw, sh] = [Math.min(worldSize, u0 + view.viewSize) - sx, Math.min(worldSize, v0 + view.viewSize) - sy];
    if (sw <= 0 || sh <= 0) return null;
    const scale = view.mapSize / view.viewSize;
    return { sx, sy, sw, sh, dx: (sx - u0) * scale, dy: (sy - v0) * scale, dw: sw * scale, dh: sh * scale };
}

/** rotation.y のキャラクターが向いている方向 (長さ 1)。0 で北を向く */
export function forwardOnMap(rotationY: number): MapPoint {
    return [Math.sin(rotationY), -Math.cos(rotationY)];
}

/** 地図を反時計回りに mapRotation 回したとき、方位の文字が来る方向 (長さ 1) */
export function compassPoint(angle: number, mapRotation: number): MapPoint {
    return forwardOnMap(angle - mapRotation);
}
