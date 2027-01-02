import { PointerEventTypes, type Scene } from "@babylonjs/core";

/** マウスが 3D の画面の上にあるか。指やペンは数えない */
export class MouseOver {
    private isInside = false;

    /** onLeave は、マウスが画面の外やパネルの上へ出たときに呼ぶ */
    constructor(scene: Scene, onLeave: () => void) {
        scene.onPointerObservable.add((info) => {
            this.isInside = (info.event as PointerEvent).pointerType === "mouse";
        }, PointerEventTypes.POINTERMOVE);
        scene.getEngine().onCanvasPointerOutObservable.add(() => {
            this.isInside = false;
            onLeave();
        });
    }

    get isOver(): boolean {
        return this.isInside;
    }
}
