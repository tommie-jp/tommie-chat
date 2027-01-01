import { Color3, Mesh, StandardMaterial, VertexBuffer, VertexData, type Scene } from "@babylonjs/core";

/** 炎を出す所。焚き火の飾りは、そのまま渡せる */
export interface FlameSpot {
    x: number;
    /** 炎の根元の高さ。書かなければ地面 */
    y?: number;
    z: number;
    scale: number;
    /** #rrggbb */
    color: string;
}

/** 炎 1 本。大きさと位置は、焚き火の倍率 1 のときのマス */
interface Tongue {
    x: number;
    z: number;
    radius: number;
    height: number;
    /** 焚き火の色に、明るい芯の色を混ぜる割合 (根元と先) */
    glow: readonly [root: number, tip: number];
    phase: number;
}

/** 外側の炎から順に描き、まん中の明るい芯を最後に重ねる */
const TONGUES: readonly Tongue[] = [
    { x: -0.01, z: -0.08, radius: 0.055, height: 0.28, glow: [0.8, 0.2], phase: 5.6 },
    { x: -0.07, z: 0.05, radius: 0.055, height: 0.32, glow: [0.7, 0.1], phase: 4.4 },
    { x: 0.08, z: 0.03, radius: 0.055, height: 0.29, glow: [0.8, 0.2], phase: 2.1 },
    { x: 0, z: 0, radius: 0.095, height: 0.5, glow: [0.6, 0], phase: 0 },
    { x: 0, z: 0, radius: 0.05, height: 0.3, glow: [1, 0.8], phase: 0.4 },
];
/** 炎の形。根元から先までの、高さの割合と太さの割合 */
const PROFILE = [[0, 0.6], [0.15, 1], [0.35, 0.92], [0.55, 0.66], [0.78, 0.33], [1, 0]] as const;
const SIDES = 7;
const ROOT_ALPHA = 0.85;
const TIP_ALPHA = 0.5;
/** この倍率の焚き火を、ゆれる速さの基準にする */
const BASE_SCALE = 2.4;
const YELLOW = Color3.FromHexString("#ffe066");

/** 炎の芯の色。赤やだいだいの火は黄色く、青や紫の火は白に近い色で光らせる */
const glowOf = (color: Color3): Color3 => (color.r > color.b ? YELLOW : Color3.Lerp(color, Color3.White(), 0.65));

interface Flame {
    fire: FlameSpot;
    mesh: Mesh;
    positions: Float32Array;
    /** ほかの焚き火とゆれ方をずらす */
    shift: number;
}

/** 焚き火とたいまつの炎。火ごとに 1 つのメッシュで、頂点を動かしてゆらす */
export class CampfireFlame {
    private readonly material: StandardMaterial;
    private flames: Flame[] = [];

    constructor(private readonly scene: Scene) {
        this.material = new StandardMaterial("campfireFlame", scene);
        this.material.disableLighting = true; // 自分で光って見えるよう、影を付けない
        this.material.emissiveColor = Color3.White(); // 頂点の色が掛かる
    }

    /** 炎をすべて置き換える */
    set(spots: readonly FlameSpot[]): void {
        for (const { mesh } of this.flames) mesh.dispose();
        this.flames = spots.map((fire, i) => {
            const positions = new Float32Array(TONGUES.length * PROFILE.length * SIDES * 3);
            const shift = i * 1.7;
            fillPositions(positions, fire, shift, 0);
            return { fire, positions, shift, mesh: this.createMesh(fire, positions) };
        });
    }

    /** 時刻 sec (秒) の形にする。毎フレーム呼ぶ */
    sway(sec: number): void {
        for (const { fire, mesh, positions, shift } of this.flames) {
            fillPositions(positions, fire, shift, sec);
            mesh.updateVerticesData(VertexBuffer.PositionKind, positions);
        }
    }

    private createMesh(fire: FlameSpot, positions: Float32Array): Mesh {
        const data = new VertexData();
        data.positions = positions;
        data.colors = createColors(fire);
        data.indices = createIndices();
        const mesh = new Mesh("campfireFlame", this.scene);
        data.applyToMesh(mesh, true);
        mesh.hasVertexAlpha = true;
        mesh.material = this.material;
        mesh.isPickable = false; // クリックすると、下の地面へ歩けるようにする
        return mesh;
    }
}

/** 下から上へ伝わる波で、先へ行くほど大きく横にゆらす。速さの違う波を混ぜ、くり返しに見せない */
function fillPositions(positions: Float32Array, fire: FlameSpot, shift: number, now: number): void {
    const sec = now * Math.sqrt(BASE_SCALE / fire.scale); // 大きい火ほど、ゆったり動く
    let at = 0;
    for (const tongue of TONGUES) {
        const phase = tongue.phase + shift;
        const height = tongue.height * (1 + 0.12 * Math.sin(sec * 7 + phase) + 0.07 * Math.sin(sec * 12.7 + phase * 2));
        for (const [h, width] of PROFILE) {
            const lean = tongue.height * h ** 1.5;
            const dx = lean * (0.2 * Math.sin(sec * 4.3 - h * 4 + phase) + 0.08 * Math.sin(sec * 9.1 - h * 7 + phase * 3));
            const dz = lean * (0.16 * Math.sin(sec * 3.7 - h * 4 + phase * 2) + 0.07 * Math.sin(sec * 8.3 - h * 7 + phase));
            for (let side = 0; side < SIDES; side++) {
                const angle = side / SIDES * Math.PI * 2;
                positions[at++] = fire.x + (tongue.x + dx + Math.cos(angle) * tongue.radius * width) * fire.scale;
                positions[at++] = (fire.y ?? 0) + h * height * fire.scale;
                positions[at++] = fire.z + (tongue.z + dz + Math.sin(angle) * tongue.radius * width) * fire.scale;
            }
        }
    }
}

/** 根元は明るく濃く、先は焚き火の色で薄く */
function createColors(fire: FlameSpot): number[] {
    const color = Color3.FromHexString(fire.color);
    const bright = glowOf(color);
    return TONGUES.flatMap(({ glow: [root, tip] }) => PROFILE.flatMap(([h]) => {
        const { r, g, b } = Color3.Lerp(color, bright, root + (tip - root) * h);
        const alpha = ROOT_ALPHA + (TIP_ALPHA - ROOT_ALPHA) * h;
        return Array.from({ length: SIDES }, () => [r, g, b, alpha]).flat();
    }));
}

function createIndices(): number[] {
    const indices: number[] = [];
    for (let tongue = 0; tongue < TONGUES.length; tongue++) {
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
