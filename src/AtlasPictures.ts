import { ATLAS_PATH_MODELS, GRASS_RECT, pathRect, type AtlasRect } from "./GroundAtlas";

/** 地面の絵 (GroundAtlas) から読み取った、ミニマップに描くための道の形 */
export interface AtlasPictures {
    /** 道の色 (0xrrggbb)。土だけの絵の平均 */
    dirt: number;
    /** pictureKey(道の名前, 向き) → 地図の 1 マスごとの、道が占める割合 (0〜1)。北を上にした並びで、1 行に cells 個 */
    coverage: ReadonlyMap<string, Float32Array>;
}

/** 土だけの絵 */
const DIRT_MODEL = "tile_pathOpen";

export function pictureKey(model: string, rot: number): string {
    return `${model}/${rot}`;
}

type Rgb = readonly [r: number, g: number, b: number];

function meanOf(rgba: ArrayLike<number>): Rgb {
    const sum = [0, 0, 0];
    for (let i = 0; i + 3 < rgba.length; i += 4) {
        for (let k = 0; k < 3; k++) sum[k] += rgba[i + k];
    }
    const count = Math.max(1, Math.floor(rgba.length / 4));
    return [sum[0] / count, sum[1] / count, sum[2] / count];
}

const distance = (rgba: ArrayLike<number>, at: number, [r, g, b]: Rgb): number =>
    (rgba[at] - r) ** 2 + (rgba[at + 1] - g) ** 2 + (rgba[at + 2] - b) ** 2;

/** 1 枚の道の絵 (一辺 size 画素) を cells × cells マスに分けて、マスごとの、土の色に近い画素の割合を返す */
function pathRatios(rgba: ArrayLike<number>, size: number, cells: number, grass: Rgb, dirt: Rgb): Float32Array {
    const block = size / cells; // 1 マスにあたる画素の幅
    const ratios = new Float32Array(cells * cells);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const at = (y * size + x) * 4;
            if (distance(rgba, at, dirt) < distance(rgba, at, grass)) ratios[Math.floor(y / block) * cells + Math.floor(x / block)] += 1 / (block * block);
        }
    }
    return ratios;
}

/**
 * 道の絵を、地図のマスごとの「道が占める割合」に直す。1 枚のタイルを cells × cells マスに分ける。
 * read は、画像の四角の中の画素 (RGBA、1 行ずつ) を返す。画素は、草の絵と土の絵のどちらの色に近いかで、道かどうかを決める
 */
export function readAtlasPictures(read: (rect: AtlasRect) => ArrayLike<number>, cells: number): AtlasPictures {
    const grass = meanOf(read(GRASS_RECT));
    const dirt = meanOf(read(pathRect(DIRT_MODEL, 0)));
    const coverage = new Map<string, Float32Array>();
    for (const model of ATLAS_PATH_MODELS) {
        for (let rot = 0; rot < 4; rot++) {
            const rect = pathRect(model, rot);
            coverage.set(pictureKey(model, rot), pathRatios(read(rect), rect.size, cells, grass, dirt));
        }
    }
    return { dirt: (Math.round(dirt[0]) << 16) | (Math.round(dirt[1]) << 8) | Math.round(dirt[2]), coverage };
}

/**
 * 地面の絵を読み込んで、道の形を読み取る。画像は読み取ったら手放し、持つのはマスごとの割合だけ。
 * 画面と同じオリジンの画像でないと、画素を読めない
 */
export async function loadAtlasPictures(url: string, cells: number): Promise<AtlasPictures> {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = GRASS_RECT.size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("2D の描画ができません");
    const pictures = readAtlasPictures(({ left, top, size }) => {
        context.clearRect(0, 0, size, size);
        context.drawImage(image, left, top, size, size, 0, 0, size, size);
        return context.getImageData(0, 0, size, size).data;
    }, cells);
    canvas.width = canvas.height = 0; // すぐに解放させる
    return pictures;
}
