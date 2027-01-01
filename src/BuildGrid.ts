import { Color3, MeshBuilder, type Mesh, type Scene } from "@babylonjs/core";
import { GridMaterial } from "@babylonjs/materials";

/** 市松模様の草の上でも、道の上でも読める濃さの緑 */
const LINE_COLOR = "#3f7a3a";
/** 地面のタイル 1 枚 (4 マス) ごとの線を濃くし、間の線はこの割合まで薄くする */
const TILE_CELLS = 4;
const CELL_LINE_VISIBILITY = 0.55;
const OPACITY = 0.6;

/** ビルドモードの間だけ、ブロックを置くマス目を地面の上に出す。地面のタイルは平面を覆うので、線だけを別に描く */
export class BuildGrid {
    private mesh: Mesh | null = null;
    private readonly material: GridMaterial;
    private isShown = false;

    constructor(
        private readonly scene: Scene,
        /** 線の高さ。地面のタイルより上、足元の印より下にする */
        private readonly height: number,
    ) {
        this.material = new GridMaterial("buildGrid", scene);
        this.material.lineColor = Color3.FromHexString(LINE_COLOR);
        this.material.mainColor = this.material.lineColor; // 線のふちに、別の色をにじませない
        this.material.gridRatio = 1;
        this.material.majorUnitFrequency = TILE_CELLS;
        this.material.minorUnitVisibility = CELL_LINE_VISIBILITY;
        this.material.opacity = OPACITY;
        this.material.linesOnly = true;
        this.material.needDepthPrePass = false; // 線の奥行きを書くと、上に重なる印や半透明のブロックが欠ける
        this.material.disableDepthWrite = true;
        this.material.zOffset = -1; // 遠くで、すぐ下のタイルとちらつかないようにする
    }

    setRoomSize(size: number): void {
        this.mesh?.dispose();
        this.mesh = MeshBuilder.CreateGround("buildGrid", { width: size, height: size }, this.scene);
        this.mesh.position.y = this.height;
        this.mesh.material = this.material;
        this.mesh.isPickable = false;
        this.mesh.alphaIndex = 0; // 半透明の物の中で最初に描く
        this.mesh.freezeWorldMatrix();
        this.mesh.setEnabled(this.isShown);
    }

    setVisible(isShown: boolean): void {
        this.isShown = isShown;
        this.mesh?.setEnabled(isShown);
    }
}
