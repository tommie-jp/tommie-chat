import { Color3, Material, Mesh, Scene, StandardMaterial, TransformNode, VertexData } from "@babylonjs/core";

/** 自分のアバターの ID */
export const SELF_AVATAR_ID = "__self__";
/** 五角形の厚みの中心の高さ。底が地面から少し浮く */
export const STAND_Y = 0.025 + 0.01;

const SELF_COLOR = new Color3(1, 0, 0);
const OTHER_COLOR = new Color3(0.4, 0.75, 0.95);
const FRONT_ALPHA = 0.8;
const BACK_ALPHA = 0.4;

interface FrontBack<T> {
    front: T;
    back: T;
}

/** 五角形の形。向きが分かるように、先頭の三角形と後ろの四角形に分ける */
function buildStandShape(): FrontBack<VertexData> {
    const y = 0.025; // baseThickness(0.05) / 2
    // 頂点座標（上面5点 + 底面5点）
    const p = [
        [0, y, -0.5], [0.5, y, -0.1], [0.5, y, 0.5], [-0.5, y, 0.5], [-0.5, y, -0.1],
        [0, -y, -0.5], [0.5, -y, -0.1], [0.5, -y, 0.5], [-0.5, -y, 0.5], [-0.5, -y, -0.1],
    ];
    const v = (i: number) => p[i];
    // Front mesh: 先頭三角形（p0-p1-p4 + 底面 + 側面）
    const fPos: number[] = [], fInd: number[] = [];
    let fi = 0;
    const fAdd = (a: number[], b: number[], c: number[]) => {
        fPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        fInd.push(fi, fi + 1, fi + 2); fi += 3;
    };
    const fQuad = (a: number[], b: number[], c: number[], d: number[]) => { fAdd(a, b, c); fAdd(a, c, d); };
    fAdd(v(0), v(4), v(1));
    fAdd(v(5), v(6), v(9));
    fQuad(v(0), v(1), v(6), v(5));
    fQuad(v(4), v(0), v(5), v(9));
    const fNorm: number[] = [];
    VertexData.ComputeNormals(fPos, fInd, fNorm);
    const front = new VertexData();
    front.positions = fPos; front.indices = fInd; front.normals = fNorm;
    // Back mesh: 後方四角形（p1-p2-p3-p4 + 底面 + 側面）
    const bPos: number[] = [], bInd: number[] = [];
    let bi = 0;
    const bAdd = (a: number[], b: number[], c: number[]) => {
        bPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        bInd.push(bi, bi + 1, bi + 2); bi += 3;
    };
    const bQuad = (a: number[], b: number[], c: number[], d: number[]) => { bAdd(a, b, c); bAdd(a, c, d); };
    bQuad(v(1), v(2), v(3), v(4));
    bQuad(v(9), v(8), v(7), v(6));
    bQuad(v(1), v(2), v(7), v(6));
    bQuad(v(2), v(3), v(8), v(7));
    bQuad(v(3), v(4), v(9), v(8));
    const bNorm: number[] = [];
    VertexData.ComputeNormals(bPos, bInd, bNorm);
    const back = new VertexData();
    back.positions = bPos; back.indices = bInd; back.normals = bNorm;
    return { front, back };
}

/** アバターの足元の五角形。形と材質は、全員で使い回す */
export class AvatarStands {
    private shape: FrontBack<VertexData> | null = null;
    private readonly materials = new Map<string, FrontBack<StandardMaterial>>();

    constructor(private readonly scene: Scene) {}

    create(id: string, parent: TransformNode): TransformNode {
        const stand = new TransformNode("sprStand_" + id, this.scene);
        stand.parent = parent;
        stand.position.y = STAND_Y;

        this.shape ??= buildStandShape();
        const materials = id === SELF_AVATAR_ID ? this.materialsOf("self", SELF_COLOR) : this.materialsOf("default", OTHER_COLOR);
        this.addMesh("sprStandFront_" + id, stand, this.shape.front, materials.front);
        this.addMesh("sprStandBack_" + id, stand, this.shape.back, materials.back);
        return stand;
    }

    /** アバターのメッシュの材質を片付ける。五角形の材質は残す (捨てると、残りの人の五角形まで白くなる) */
    disposeMaterial(mesh: { material: Material | null }): void {
        const material = mesh.material as StandardMaterial | null;
        if (!material || this.isShared(material)) return;
        material.diffuseTexture?.dispose();
        material.dispose();
    }

    private isShared(material: Material): boolean {
        return [...this.materials.values()].some(({ front, back }) => material === front || material === back);
    }

    private addMesh(name: string, stand: TransformNode, shape: VertexData, material: StandardMaterial): void {
        const mesh = new Mesh(name, this.scene);
        shape.applyToMesh(mesh);
        mesh.material = material;
        mesh.parent = stand;
    }

    private materialsOf(name: string, color: Color3): FrontBack<StandardMaterial> {
        const cached = this.materials.get(name);
        if (cached) return cached;
        const created = {
            front: this.createMaterial("sprBaseMatFront_" + name, color, FRONT_ALPHA),
            back: this.createMaterial("sprBaseMatBack_" + name, color, BACK_ALPHA),
        };
        this.materials.set(name, created);
        return created;
    }

    private createMaterial(name: string, color: Color3, alpha: number): StandardMaterial {
        const material = new StandardMaterial(name, this.scene);
        material.diffuseColor = color;
        material.alpha = alpha;
        material.specularColor = Color3.Black();
        material.backFaceCulling = false;
        material.needDepthPrePass = true;
        return material;
    }
}
