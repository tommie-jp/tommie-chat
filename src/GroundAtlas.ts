/** 地面のタイルに貼る絵をまとめた画像。草と道の絵があり、道のタイルはこの絵だけで描く */
export const PIPOYA_GROUND_URL = "/models/pipoya/ground_atlas.png";

/** 画像の中の道の順。0 番は草で、その後ろに、道 1 種類につき向き 0〜3 の 4 枚が並ぶ */
const PATH_MODELS = [
    "Tile", "End", "Straight", "Bend", "Split", "Cross", "EndClosed", "Rocks", "BendBank",
    "Open", "Side", "SideOpen", "Corner", "CornerSmall",
].map((name) => `tile_path${name}`);

const ATLAS_SIZE = 1024;
/** 1 枚に割り当てた幅。まわりの 32px は、遠くで縮めたときに隣の絵が混ざらないようにする余白 */
const CELL_SIZE = 128;
const MARGIN = 32;
const TILE_SIZE = CELL_SIZE - MARGIN * 2;
const COLUMNS = ATLAS_SIZE / CELL_SIZE;
const GRASS_CELL = 0;
/** 何も描いていない白い所。頂点の色がそのまま出る */
const WHITE_CELL = COLUMNS * COLUMNS - 1;

export type GroundUv = readonly [u: number, v: number];

/** 画像の中の、絵 1 枚の四角 (画素)。余白は入れない。右が東 (x の減るほう)、下が南 (z の増えるほう) で、北を上にした地図と同じ向き */
export interface AtlasRect {
    left: number;
    top: number;
    size: number;
}

/** 絵を貼る道の名前 */
export const ATLAS_PATH_MODELS: readonly string[] = PATH_MODELS;

function cellRect(cell: number): AtlasRect {
    return { left: (cell % COLUMNS) * CELL_SIZE + MARGIN, top: Math.floor(cell / COLUMNS) * CELL_SIZE + MARGIN, size: TILE_SIZE };
}

/** 道のタイルの絵の四角 */
export function pathRect(model: string, rot: number): AtlasRect {
    return cellRect(1 + PATH_MODELS.indexOf(model) * 4 + rot);
}

/** 草の絵の四角 */
export const GRASS_RECT = cellRect(GRASS_CELL);

export function isAtlasPath(model: string): boolean {
    return PATH_MODELS.includes(model);
}

/** 道のタイルの絵の、(x, z) にあたる所。x と z は、タイルの北東の角から 0〜1 */
export function pathUv(model: string, rot: number, x: number, z: number): GroundUv {
    return cellUv(1 + PATH_MODELS.indexOf(model) * 4 + rot, x, z);
}

export function grassUv(x: number, z: number): GroundUv {
    return cellUv(GRASS_CELL, x, z);
}

/** 土だけの絵の、(x, z) にあたる所 */
export function dirtUv(x: number, z: number): GroundUv {
    return pathUv("tile_pathOpen", 0, x, z);
}

export const WHITE_UV = cellUv(WHITE_CELL, 0.5, 0.5);

/** 絵の右は x の減るほう、下は z の増えるほう (最初のカメラで見たときの右と手前) */
function cellUv(cell: number, x: number, z: number): GroundUv {
    const { left, top } = cellRect(cell);
    return [(left + (1 - x) * TILE_SIZE) / ATLAS_SIZE, 1 - (top + z * TILE_SIZE) / ATLAS_SIZE];
}
