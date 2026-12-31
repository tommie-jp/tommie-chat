import { Color3, Mesh, MeshBuilder, Scene, StandardMaterial } from "@babylonjs/core";

const BOX_SIZE = 0.8;

/** 宝の箱 (黄色い立方体) */
export class TreasureBox {
    private readonly mesh: Mesh;

    constructor(scene: Scene) {
        this.mesh = MeshBuilder.CreateBox("treasureBox", { size: BOX_SIZE }, scene);
        this.mesh.position.y = BOX_SIZE / 2;
        const material = new StandardMaterial("treasureBoxMat", scene);
        material.diffuseColor = new Color3(1.0, 0.8, 0.1);
        material.emissiveColor = new Color3(0.4, 0.3, 0.0);
        this.mesh.material = material;
        this.mesh.isPickable = false; // 箱をクリックしても、下の地面へ歩けるようにする
        this.mesh.isVisible = false;
    }

    show(x: number, z: number): void {
        this.mesh.position.x = x;
        this.mesh.position.z = z;
        this.mesh.isVisible = true;
    }

    hide(): void {
        this.mesh.isVisible = false;
    }
}
