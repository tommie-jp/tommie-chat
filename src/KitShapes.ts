import { Color3, ImportMeshAsync, Mesh, StandardMaterial, VertexData, type Scene } from "@babylonjs/core";
import { createPickShape, type PickShape } from "./SceneryPick";

/** 影の側が暗く沈まないように足す明るさ。SceneryModel とそろえる */
const GLOW = new Color3(0.05, 0.05, 0.05);

/** まとめた GLB の中の、部品 1 つの形。色は頂点に持つ */
export interface KitShape {
    positions: ArrayLike<number>;
    normals: ArrayLike<number>;
    colors: ArrayLike<number>;
    indices: ArrayLike<number>;
    pick: PickShape;
}

const loadings = new WeakMap<Scene, Map<string, Promise<Map<string, KitShape>>>>();

/** 何種類ものモデルを 1 つにまとめた、色を頂点に持つ GLB を読む。部品の名前ごとの形を返す。同じ GLB は 1 回だけ読み、失敗したら次に呼ばれたときにやり直す */
export function loadKitShapes(scene: Scene, url: string): Promise<Map<string, KitShape>> {
    const byUrl = loadings.get(scene) ?? new Map<string, Promise<Map<string, KitShape>>>();
    loadings.set(scene, byUrl);
    const loading = byUrl.get(url) ?? importKitShapes(scene, url).catch((e: unknown) => {
        byUrl.delete(url);
        throw e;
    });
    byUrl.set(url, loading);
    return loading;
}

async function importKitShapes(scene: Scene, url: string): Promise<Map<string, KitShape>> {
    const { meshes } = await ImportMeshAsync(url, scene);
    const shapes = new Map<string, KitShape>();
    for (const mesh of meshes) {
        if (!(mesh instanceof Mesh) || mesh.getTotalVertices() === 0) continue;
        mesh.bakeTransformIntoVertices(mesh.computeWorldMatrix(true)); // 左右の反転を形に焼き込む
        mesh.flipFaces(); // glTF の面の表裏を、Babylon.js が作るメッシュと同じ向きにする
        const { positions, normals, colors, indices } = VertexData.ExtractFromMesh(mesh, true, true);
        if (!positions || !normals || !colors || !indices) continue;
        shapes.set(mesh.name, { positions, normals, colors, indices, pick: createPickShape([{ positions, indices }]) });
    }
    for (const mesh of [...meshes]) mesh.dispose(false, true);
    return shapes;
}

/** 頂点の色をそのまま出す材質 */
export function createKitMaterial(scene: Scene, name: string): StandardMaterial {
    const material = new StandardMaterial(name, scene);
    material.emissiveColor = GLOW;
    material.specularColor = Color3.Black();
    return material;
}

/** 頂点の色を、光の計算をせずにそのまま出す材質。画面いっぱいに描く地面のように、塗る面積の広い物に使う */
export function createFlatKitMaterial(scene: Scene, name: string): StandardMaterial {
    const material = new StandardMaterial(name, scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.specularColor = Color3.Black();
    return material;
}
