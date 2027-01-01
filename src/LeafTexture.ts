import { Texture, type Scene } from "@babylonjs/core";

/** 木の葉の色に掛ける、白黒の濃淡。入手元とライセンスは、同じ場所の .LICENSE.txt */
export const LEAVES_URL = "/models/nature/leaves_gray.png";
/** 画像の 1 辺 (ドット) */
const IMAGE_SIZE = 64;
/** 画像の平均の明るさ。葉の色をこの分だけ明るくして、貼っても全体の明るさを変えない */
export const LEAVES_MEAN = 0.8786;
/** 画像 1 枚を貼る幅 (マス) */
export const LEAVES_SIZE = 3;
/** 画像の中の、真っ白な点のまん中。幹はここだけを使い、元の色のまま出す */
export const WHITE_UV: LeafUv = [(52 + 0.5) / IMAGE_SIZE, 1 - (4 + 0.5) / IMAGE_SIZE];

export type LeafUv = readonly [u: number, v: number];

/** 法線 (nx, ny, nz) の面の上の点 (x, y, z) に貼る、画像の位置。面に沿って測るので、斜めの面でも伸びない。上下は画像の上下とそろえる */
export function leafUv(x: number, y: number, z: number, nx: number, ny: number, nz: number): LeafUv {
    const level = Math.hypot(nx, nz);
    // 右へ向かう水平の線。真上や真下を向いた面では決まらないので、x の向きにする
    const [rightX, rightZ] = level < 1e-3 ? [1, 0] : [nz / level, -nx / level];
    // 面に沿って上へ向かう線。法線と右の線の外積
    const [upX, upY, upZ] = [ny * rightZ, nz * rightX - nx * rightZ, -ny * rightX];
    return [(x * rightX + z * rightZ) / LEAVES_SIZE, (x * upX + y * upY + z * upZ) / LEAVES_SIZE];
}

/** 葉の模様を読み込む。読めなければ null */
export async function loadLeafTexture(scene: Scene): Promise<Texture | null> {
    let texture!: Texture;
    const isLoaded = await new Promise<boolean>((resolve) => {
        texture = new Texture(LEAVES_URL, scene, {
            samplingMode: Texture.NEAREST_LINEAR_MIPLINEAR, // 近くではドットをくっきり、遠くではちらつかせない (地面と同じ)
            onLoad: () => resolve(true),
            onError: (message) => {
                console.warn(`LeafTexture: ${LEAVES_URL} を読み込めないため、葉の模様を出しません:`, message);
                resolve(false);
            },
        });
    });
    if (isLoaded) return texture;
    texture.dispose(); // 残すと、Babylon.js の代わりの画像が貼られる
    return null;
}
