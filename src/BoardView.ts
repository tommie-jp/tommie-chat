import {
    Color3, Color4, DynamicTexture, Matrix, Mesh, MeshBuilder, StandardMaterial, Vector3, VertexBuffer,
    type BaseTexture, type Nullable, type Observer, type Ray, type Scene,
} from "@babylonjs/core";
import { PAPER_HEIGHT, PAPER_WIDTH, drawBoardText, loadBoardPicture } from "./BoardText";
import { createPickShape, pickItem, type PickShape, type SceneryHit } from "./SceneryPick";
import type { SceneryItem } from "./ScenerySystem";
import type { SeeThroughModels } from "./SeeThroughView";
import type { TopShape } from "./TopView";

/** 紙の幅と高さ (倍率 1 のときのマス)。縦横の比は、絵と同じにする */
const PAPER_W = 7;
const PAPER_H = (PAPER_W * PAPER_HEIGHT) / PAPER_WIDTH;
/** 紙のまん中の高さ。下を歩く人に文が隠れないよう、板の下を空ける */
const PAPER_Y = 2.6;
/** 紙が板から浮く幅。近すぎると、遠くから見たときに板と重なってちらつく */
const PAPER_GAP = 0.04;
const PLANK_DEPTH = 0.16;
const POST_X = 3.45;

const WOOD = Color4.FromHexString("#9a6a3cff");
const DARK_WOOD = Color4.FromHexString("#6b4423ff");
/** 影の側が暗く沈まないように足す明るさ */
const GLOW = new Color3(0.12, 0.12, 0.12);

/** 木の部品。正面は -Z (向き 0 で北)。いちばん広い屋根が、サーバーの boardHalfWidth に収まるようにする */
const WOOD_PARTS: readonly { size: readonly [w: number, h: number, d: number]; at: readonly [x: number, y: number, z: number]; color: Color4 }[] = [
    { size: [0.24, 4.5, 0.24], at: [-POST_X, 2.25, 0.16], color: DARK_WOOD }, // 柱
    { size: [0.24, 4.5, 0.24], at: [POST_X, 2.25, 0.16], color: DARK_WOOD },
    { size: [PAPER_W + 0.4, PAPER_H + 0.4, PLANK_DEPTH], at: [0, PAPER_Y, 0], color: WOOD }, // 板
    { size: [7.9, 0.16, 0.8], at: [0, 4.5, 0], color: DARK_WOOD }, // 雨よけの屋根
];

/** 文を描いた絵。redraw で描き直す */
export interface BoardPaper {
    texture: BaseTexture;
    redraw(text: string): void;
}

/** 紙の材質と、今書いてある文。景色を読み直しても使い回す */
interface Sheet {
    paper: BoardPaper;
    material: StandardMaterial;
    text: string | null;
}

interface Board {
    items: readonly [SceneryItem];
    meshes: readonly Mesh[];
    sheet: Sheet;
}

export function createBoardPaper(scene: Scene): BoardPaper {
    const texture = new DynamicTexture("boardPaper", { width: PAPER_WIDTH, height: PAPER_HEIGHT }, scene, true);
    texture.anisotropicFilteringLevel = 8; // 斜めから見ても文字がぼけないようにする
    texture.clone = () => texture; // 透かすときの材質も同じ絵を使う。DynamicTexture の複製は白紙になる
    let latest = "";
    const draw = (picture: CanvasImageSource | null): void => {
        drawBoardText(texture.getContext() as unknown as CanvasRenderingContext2D, latest, picture);
        texture.update();
    };
    return {
        texture,
        redraw: (text) => {
            latest = text;
            draw(null); // 画像を待つ間も、文は読めるようにする
            void loadBoardPicture().then((picture) => { if (picture) draw(picture); }); // 失敗は loadBoardPicture が知らせる
        },
    };
}

/** ミニマップに描くための形 (倍率 1)。木の部品の上の面だけを並べる */
export function boardTopShape(): TopShape {
    const positions: number[] = [];
    const indices: number[] = [];
    const colors: number[] = [];
    for (const { size: [w, h, d], at: [x, y, z], color } of WOOD_PARTS) {
        const first = positions.length / 3;
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            positions.push(x + sx * w / 2, y + h / 2, z + sz * d / 2);
            colors.push(color.r, color.g, color.b, 1);
        }
        indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    return { positions, indices, colors };
}

/** ray が、掲示板の文の側に向かっているか */
export function isReadingSide(item: SceneryItem, { direction }: Ray): boolean {
    return direction.x * Math.sin(item.rot) + direction.z * Math.cos(item.rot) > 0;
}

/** 文をいつも表に書いてある、大きな掲示板。1 枚ずつ描く */
export class BoardView implements SeeThroughModels {
    private boards: readonly Board[] = [];
    private sheets: readonly Sheet[] = [];
    private shape: PickShape | undefined;
    private woodMaterial: StandardMaterial | undefined;
    private observer: Nullable<Observer<Scene>> = null;

    constructor(
        private readonly scene: Scene,
        /** 板に書く文を、今の言語で返す */
        private readonly textOf: (item: SceneryItem) => string,
        private readonly createPaper: (scene: Scene) => BoardPaper = createBoardPaper,
    ) {}

    get parts(): SeeThroughModels["parts"] {
        return this.boards;
    }

    shapeOf(): PickShape | undefined {
        return this.shape;
    }

    takeOut(item: SceneryItem): readonly Mesh[] {
        return this.boards.find(({ items }) => items[0] === item)?.meshes ?? [];
    }

    putBack(): void { /* 1 枚ずつ描いているので、戻す物はない */ }

    set(items: readonly SceneryItem[]): void {
        this.scene.onBeforeRenderObservable.remove(this.observer);
        for (const mesh of this.boards.flatMap(({ meshes }) => meshes)) mesh.dispose();
        this.sheets = [...this.sheets, ...items.slice(this.sheets.length).map(() => this.createSheet())];
        this.boards = items.map((item, i) => this.createBoard(item, this.sheets[i]));
        // 言語を切り替えたら、文を書き直す
        this.observer = items.length > 0 ? this.scene.onBeforeRenderObservable.add(() => this.boards.forEach((board) => this.write(board))) : null;
    }

    /** 文がいつも見えているので、名前の札は出さない (札が文を隠す) */
    pick(ray: Ray): SceneryHit | null {
        const hit = pickItem(ray, this.boards.map(({ items }) => items[0]), () => this.shape);
        return hit && { ...hit, isLabeled: true };
    }

    private write({ items: [item], sheet }: Board): void {
        const text = this.textOf(item);
        if (text === sheet.text) return;
        sheet.text = text;
        sheet.paper.redraw(text);
    }

    private createSheet(): Sheet {
        const paper = this.createPaper(this.scene);
        const material = new StandardMaterial("boardPaper", this.scene);
        material.diffuseTexture = paper.texture;
        material.emissiveColor = Color3.White(); // 影の向きによらず読めるよう、絵の色のまま出す
        material.disableLighting = true;
        return { paper, material, text: null };
    }

    private createBoard(item: SceneryItem, sheet: Sheet): Board {
        const wood = this.createWood();
        this.shape ??= createPickShape([{ positions: wood.getVerticesData(VertexBuffer.PositionKind) ?? [], indices: wood.getIndices() ?? [] }]);
        const plane = MeshBuilder.CreatePlane("boardPaper", { width: PAPER_W, height: PAPER_H }, this.scene);
        plane.bakeTransformIntoVertices(Matrix.Translation(0, PAPER_Y, -PLANK_DEPTH / 2 - PAPER_GAP));
        plane.material = sheet.material;
        const meshes = [wood, plane];
        for (const mesh of meshes) {
            mesh.position.set(item.x, 0, item.z);
            mesh.rotation.y = item.rot;
            mesh.scaling.setAll(item.scale);
            mesh.isPickable = false; // クリックの判定は pick で行う
        }
        const board: Board = { items: [item], meshes, sheet };
        this.write(board);
        return board;
    }

    private createWood(): Mesh {
        const boxes = WOOD_PARTS.map(({ size: [width, height, depth], at, color }) => {
            const box = MeshBuilder.CreateBox("boardWood", { width, height, depth, faceColors: Array(6).fill(color) }, this.scene);
            box.position = Vector3.FromArray(at);
            return box;
        });
        const wood = Mesh.MergeMeshes(boxes, true)!; // 箱が 1 つでもあれば、null にならない
        wood.material = this.woodMaterial ??= this.createWoodMaterial();
        return wood;
    }

    private createWoodMaterial(): StandardMaterial {
        const material = new StandardMaterial("boardWood", this.scene);
        material.emissiveColor = GLOW;
        material.specularColor = Color3.Black();
        return material;
    }
}
