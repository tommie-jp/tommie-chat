import { Color3, Mesh, StandardMaterial, VertexData, type Scene } from "@babylonjs/core";
import type { GroundPlanCell } from "./GroundPlan";
import type { GroundPlanPreviewLike } from "./GroundPlanner";
import { GROUND_KIND, type GroundKindName } from "./GroundTiles";

/** 種類ごとの色。地面の編集の枠 (GroundEditor) と同じ色にする */
export const GROUND_KIND_COLORS: Record<GroundKindName, string> = { path: "#c8923c", river: "#3c9be0", erase: "#e0503c" };
const PREVIEW_ALPHA = 0.6;
/** タイルの縁を少し空けて、1 枚ずつ見分けられるようにする (タイルの辺に対する割合) */
const INSET = 0.06;
const KIND_NAMES = Object.fromEntries(Object.entries(GROUND_KIND).map(([name, number]) => [number, name])) as Record<number, GroundKindName>;

/**
 * AI が作った案の下見。敷く前のタイルを、種類ごとの色の、半透明の板で地面に重ねる。
 * 種類ごとに 1 つのメッシュにまとめる (案は 128 枚までなので、描く回数は 3 回まで)
 */
export class GroundPlanPreview implements GroundPlanPreviewLike {
    private meshes: Mesh[] = [];
    private readonly materials = new Map<GroundKindName, StandardMaterial>();

    constructor(
        private readonly scene: Scene,
        /** 板の高さ。地面のタイルより上にする */
        private readonly height: number,
        /** タイル 1 枚の辺の長さ (マス)。地面を読み込めるまでは null */
        private readonly getTileSize: () => number | null,
    ) {}

    /** cells を下見として出す。前の下見は消す */
    show(cells: readonly GroundPlanCell[]): void {
        this.hide();
        const tileSize = this.getTileSize();
        if (tileSize === null) return;
        const byKind = new Map<GroundKindName, GroundPlanCell[]>();
        for (const cell of cells) {
            const name = KIND_NAMES[cell[2]];
            if (!name) continue; // 知らない種類は出さない (敷くときに、サーバーが断る)
            byKind.set(name, [...(byKind.get(name) ?? []), cell]);
        }
        this.meshes = [...byKind].map(([name, group]) => this.build(name, group, tileSize));
    }

    hide(): void {
        for (const mesh of this.meshes) mesh.dispose();
        this.meshes = [];
    }

    private build(name: GroundKindName, cells: readonly GroundPlanCell[], tileSize: number): Mesh {
        const positions: number[] = [];
        const indices: number[] = [];
        const gap = tileSize * INSET;
        for (const [x, z] of cells) {
            const [x0, x1, z0, z1] = [x * tileSize + gap, (x + 1) * tileSize - gap, z * tileSize + gap, (z + 1) * tileSize - gap];
            const first = positions.length / 3;
            positions.push(x0, this.height, z0, x1, this.height, z0, x1, this.height, z1, x0, this.height, z1);
            indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
        }
        const mesh = new Mesh(`groundPlanPreview_${name}`, this.scene);
        const data = new VertexData();
        data.positions = positions;
        data.indices = indices;
        data.applyToMesh(mesh);
        mesh.material = this.getMaterial(name);
        mesh.isPickable = false; // 下の地面のタップを邪魔しない
        return mesh;
    }

    private getMaterial(name: GroundKindName): StandardMaterial {
        let material = this.materials.get(name);
        if (!material) {
            material = new StandardMaterial(`groundPlanPreview_${name}`, this.scene);
            material.disableLighting = true;
            material.emissiveColor = Color3.FromHexString(GROUND_KIND_COLORS[name]);
            material.alpha = PREVIEW_ALPHA;
            material.backFaceCulling = false; // 板の裏表に頼らない
            this.materials.set(name, material);
        }
        return material;
    }
}
