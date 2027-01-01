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

/** ブロックのマス (x〜x+1, z〜z+1) を地図に描くときの、左上の角。+x が左なので、x+1 の側になる */
export function blockCorner(view: MapView, x: number, z: number): MapPoint {
    return toMapPoint(view, x + 1, z);
}

/** rotation.y のキャラクターが向いている方向 (長さ 1)。0 で北を向く */
export function forwardOnMap(rotationY: number): MapPoint {
    return [Math.sin(rotationY), -Math.cos(rotationY)];
}

/** 地図を反時計回りに mapRotation 回したとき、方位の文字が来る方向 (長さ 1) */
export function compassPoint(angle: number, mapRotation: number): MapPoint {
    return forwardOnMap(angle - mapRotation);
}
