import { Color3, Mesh, StandardMaterial, VertexBuffer, VertexData, type Scene } from "@babylonjs/core";
import type { SceneryItem } from "./ScenerySystem";

/** 炎 1 本。大きさと位置は、焚き火の倍率 1 のときのマス */
interface Tongue {
    x: number;
    z: number;
    radius: number;
    height: number;
    /** 焚き火の色に、黄色を混ぜる割合 (根元と先) */
    yellow: readonly [root: number, tip: number];
    phase: number;
}

/** 外側の炎から順に描き、まん中の明るい芯を最後に重ねる */
const TONGUES: readonly Tongue[] = [
    { x: -0.01, z: -0.08, radius: 0.055, height: 0.28, yellow: [0.8, 0.2], phase: 5.6 },
    { x: -0.07, z: 0.05, radius: 0.055, height: 0.32, yellow: [0.7, 0.1], phase: 4.4 },
    { x: 0.08, z: 0.03, radius: 0.055, height: 0.29, yellow: [0.8, 0.2], phase: 2.1 },
    { x: 0, z: 0, radius: 0.095, height: 0.5, yellow: [0.6, 0], phase: 0 },
    { x: 0, z: 0, radius: 0.05, height: 0.3, yellow: [1, 0.8], phase: 0.4 },
];
/** 炎の形。根元から先までの、高さの割合と太さの割合 */
const PROFILE = [[0, 0.6], [0.15, 1], [0.35, 0.92], [0.55, 0.66], [0.78, 0.33], [1, 0]] as const;
const SIDES = 7;
const ROOT_ALPHA = 0.85;
const TIP_ALPHA = 0.5;
const YELLOW = Color3.FromHexString("#ffe066");

/** 焚き火の炎。全部の炎を 1 つのメッシュにまとめ、頂点を動かしてゆらす。描画は 1 回で済む */
export class CampfireFlame {
    private readonly material: StandardMaterial;
    private mesh: Mesh | null = null;
    private items: readonly SceneryItem[] = [];
    private positions = new Float32Array(0);

    constructor(private readonly scene: Scene) {
        this.material = new StandardMaterial("campfireFlame", scene);
        this.material.disableLighting = true; // 自分で光って見えるよう、影を付けない
        this.material.emissiveColor = Color3.White(); // 頂点の色が掛かる
    }

    /** 炎をすべて置き換える */
    set(items: readonly SceneryItem[]): void {
        this.mesh?.dispose();
        this.mesh = null;
        this.items = items;
        if (items.length === 0) return;
        this.positions = new Float32Array(items.length * TONGUES.length * PROFILE.length * SIDES * 3);
        this.fill(0);
        this.mesh = this.createMesh();
    }

    /** 時刻 sec (秒) の形にする。毎フレーム呼ぶ */
    sway(sec: number): void {
        if (!this.mesh) return;
        this.fill(sec);
        this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.positions);
    }

    /** 下から上へ伝わる波で、先へ行くほど大きく横にゆらす。速さの違う波を混ぜ、くり返しに見せない */
    private fill(sec: number): void {
        let at = 0;
        this.items.forEach((fire, i) => {
            for (const tongue of TONGUES) {
                const phase = tongue.phase + i * 1.7;
                const height = tongue.height * (1 + 0.12 * Math.sin(sec * 7 + phase) + 0.07 * Math.sin(sec * 12.7 + phase * 2));
                for (const [h, width] of PROFILE) {
                    const lean = tongue.height * h ** 1.5;
                    const dx = lean * (0.2 * Math.sin(sec * 4.3 - h * 4 + phase) + 0.08 * Math.sin(sec * 9.1 - h * 7 + phase * 3));
                    const dz = lean * (0.16 * Math.sin(sec * 3.7 - h * 4 + phase * 2) + 0.07 * Math.sin(sec * 8.3 - h * 7 + phase));
                    for (let side = 0; side < SIDES; side++) {
                        const angle = side / SIDES * Math.PI * 2;
                        this.positions[at++] = fire.x + (tongue.x + dx + Math.cos(angle) * tongue.radius * width) * fire.scale;
                        this.positions[at++] = h * height * fire.scale;
                        this.positions[at++] = fire.z + (tongue.z + dz + Math.sin(angle) * tongue.radius * width) * fire.scale;
                    }
                }
            }
        });
    }

    private createMesh(): Mesh {
        const data = new VertexData();
        data.positions = this.positions;
        data.colors = this.colors();
        data.indices = this.indices();
        const mesh = new Mesh("campfireFlame", this.scene);
        data.applyToMesh(mesh, true);
        mesh.hasVertexAlpha = true;
        mesh.material = this.material;
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        return mesh;
    }

    /** 根元は黄色く濃く、先は焚き火の色で薄く */
    private colors(): number[] {
        return this.items.flatMap((fire) => TONGUES.flatMap(({ yellow: [root, tip] }) => PROFILE.flatMap(([h]) => {
            const { r, g, b } = Color3.Lerp(Color3.FromHexString(fire.color), YELLOW, root + (tip - root) * h);
            const alpha = ROOT_ALPHA + (TIP_ALPHA - ROOT_ALPHA) * h;
            return Array.from({ length: SIDES }, () => [r, g, b, alpha]).flat();
        })));
    }

    private indices(): number[] {
        const indices: number[] = [];
        for (let tongue = 0; tongue < this.items.length * TONGUES.length; tongue++) {
            for (let row = 0; row < PROFILE.length - 1; row++) {
                const low = (tongue * PROFILE.length + row) * SIDES;
                for (let side = 0; side < SIDES; side++) {
                    const next = (side + 1) % SIDES;
                    indices.push(low + side, low + next, low + SIDES + side, low + next, low + SIDES + next, low + SIDES + side);
                }
            }
        }
        return indices;
    }
}
