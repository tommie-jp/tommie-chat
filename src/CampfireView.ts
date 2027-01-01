import type { Nullable, Observer, Scene } from "@babylonjs/core";
import { CampfireFlame } from "./CampfireFlame";
import type { SceneryItem, SceneryModelView } from "./ScenerySystem";

/** 倍率 1 のときの、石の輪の半径 (マス) */
const RING_RADIUS = 0.29;
/** 焚き火の音がいちばん大きく聞こえる距離と、聞こえなくなる距離。石の輪から測るので、大きい火ほど遠くまで届く */
const LOUD_DISTANCE = 1.3;
const SILENT_DISTANCE = 10.3;
const SOUND_INTERVAL_MS = 200;

/** 近いほど大きい 0〜1。離れると急に小さくし、遠くではかすかに聞こえるようにする */
const volumeAt = (distance: number): number =>
    Math.max(0, Math.min(1, (SILENT_DISTANCE - distance) / (SILENT_DISTANCE - LOUD_DISTANCE))) ** 2;

/** 焚き火。薪と石は GLB、炎と音はコードで作る */
export class CampfireView implements SceneryModelView {
    private readonly flame: CampfireFlame;
    private items: readonly SceneryItem[] = [];
    private observer: Nullable<Observer<Scene>> = null;
    private nextSoundAt = 0;

    constructor(
        private readonly scene: Scene,
        private readonly wood: SceneryModelView,
        private readonly sound: { setVolume(volume: number): void },
        private readonly playerPosition: () => { x: number; z: number },
    ) {
        this.flame = new CampfireFlame(scene);
    }

    set(items: readonly SceneryItem[]): void {
        this.wood.set(items);
        this.flame.set(items);
        this.items = items;
        this.scene.onBeforeRenderObservable.remove(this.observer);
        this.observer = null;
        if (items.length === 0) this.sound.setVolume(0);
        else this.observer = this.scene.onBeforeRenderObservable.add(() => this.update(performance.now()));
    }

    private update(now: number): void {
        this.flame.sway(now / 1000);
        if (now < this.nextSoundAt) return;
        this.nextSoundAt = now + SOUND_INTERVAL_MS;
        const { x, z } = this.playerPosition();
        this.sound.setVolume(volumeAt(Math.min(...this.items.map((fire) => Math.hypot(fire.x - x, fire.z - z) - RING_RADIUS * fire.scale))));
    }
}
