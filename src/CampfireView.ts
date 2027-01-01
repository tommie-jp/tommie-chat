import {
    Color3, Matrix, MeshBuilder, Quaternion, StandardMaterial, Vector3, type Mesh, type Nullable, type Observer, type Scene,
} from "@babylonjs/core";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** 炎 1 本。大きさと位置は、焚き火の倍率 1 のときのマス */
interface Tongue {
    x: number;
    z: number;
    width: number;
    height: number;
    /** 焚き火の色に、黄色を混ぜる割合 */
    yellow: number;
    phase: number;
}

/** まん中の高い炎と、それを囲む低くて黄色い炎 */
const TONGUES: readonly Tongue[] = [
    { x: 0, z: 0, width: 0.16, height: 0.42, yellow: 0, phase: 0 },
    { x: 0.08, z: 0.03, width: 0.1, height: 0.25, yellow: 0.7, phase: 2.1 },
    { x: -0.07, z: 0.05, width: 0.1, height: 0.28, yellow: 0.45, phase: 4.4 },
    { x: -0.01, z: -0.08, width: 0.1, height: 0.24, yellow: 0.7, phase: 5.6 },
];
const YELLOW = Color3.FromHexString("#ffe066");
const UP = Vector3.Up();

/** 炎ののび縮み。2 つの速さを混ぜ、くり返しに見えないようにする */
const flicker = (sec: number, phase: number): number =>
    1 + 0.13 * Math.sin(sec * 9 + phase) + 0.08 * Math.sin(sec * 15.7 + phase * 2);

/** 焚き火。薪と石は GLB、炎は光る円すいをゆらして作る。炎は全部まとめて 1 回で描く */
export class CampfireView implements SceneryModelView {
    private flame: Mesh | null = null;
    private items: readonly SceneryItem[] = [];
    private matrices = new Float32Array(0);
    private observer: Nullable<Observer<Scene>> = null;
    // 毎フレーム使うので、作り直さずに使い回す
    private readonly matrix = new Matrix();
    private readonly turn = new Quaternion();
    private readonly size = new Vector3();
    private readonly place = new Vector3();

    constructor(private readonly scene: Scene, private readonly wood: SceneryModelView) {}

    set(items: readonly SceneryItem[]): void {
        this.wood.set(items);
        this.items = items;
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = null;
        if (items.length === 0) {
            this.flame?.setEnabled(false);
            return;
        }
        const flame = this.flame ??= this.createFlame();
        this.matrices = new Float32Array(items.length * TONGUES.length * 16);
        this.sway();
        flame.thinInstanceSetBuffer("matrix", this.matrices, 16, false);
        flame.thinInstanceSetBuffer("color", this.colors(), 4);
        flame.thinInstanceRefreshBoundingInfo(true);
        flame.setEnabled(true);
        this.observer = this.scene.onBeforeRenderObservable.add(() => {
            this.sway();
            flame.thinInstanceBufferUpdated("matrix");
        });
    }

    private sway(): void {
        const sec = performance.now() / 1000;
        this.items.forEach((fire, i) => TONGUES.forEach((tongue, k) => {
            const height = tongue.height * flicker(sec, tongue.phase + i);
            this.size.set(tongue.width, height, tongue.width).scaleInPlace(fire.scale);
            Quaternion.RotationAxisToRef(UP, sec * 0.8 + tongue.phase, this.turn);
            this.place.set(fire.x + tongue.x * fire.scale, 0, fire.z + tongue.z * fire.scale);
            Matrix.ComposeToRef(this.size, this.turn, this.place, this.matrix);
            this.matrix.copyToArray(this.matrices, (i * TONGUES.length + k) * 16);
        }));
    }

    private colors(): Float32Array {
        return new Float32Array(this.items.flatMap((fire) => TONGUES.flatMap(({ yellow }) => {
            const { r, g, b } = Color3.Lerp(Color3.FromHexString(fire.color), YELLOW, yellow);
            return [r, g, b, 1];
        })));
    }

    private createFlame(): Mesh {
        // 高さ 1、底の直径 1 で、底が地面に付く円すい
        const flame = MeshBuilder.CreateCylinder(
            "campfireFlame", { diameterTop: 0, diameterBottom: 1, height: 1, tessellation: 5 }, this.scene,
        );
        flame.bakeTransformIntoVertices(Matrix.Translation(0, 0.5, 0));
        const material = new StandardMaterial("campfireFlame", this.scene);
        material.disableLighting = true; // 自分で光って見えるよう、影を付けない
        material.emissiveColor = Color3.White(); // 1 本ずつの色が掛かる
        flame.material = material;
        flame.isPickable = false;
        flame.thinInstanceEnablePicking = false;
        return flame;
    }
}
