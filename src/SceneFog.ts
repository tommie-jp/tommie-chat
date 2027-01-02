import { Scene } from "@babylonjs/core";

/**
 * フォグ (遠くの物を空の色に霞ませる効果) の入り切り。色と、霞み始める距離・霞み切る距離は、scene の値をそのまま使う。
 * 設定 (デバッグツールの 21.Fog) とは別に、一時的に消せる
 */
export class SceneFog {
    private isEnabled = true;
    private isHidden = false;

    constructor(private readonly scene: Scene) {
        this.show();
    }

    /** 設定で出しているか (一時的に消しているかどうかは含めない) */
    get enabled(): boolean {
        return this.isEnabled;
    }

    setEnabled(isEnabled: boolean): void {
        this.isEnabled = isEnabled;
        this.show();
    }

    /** フォグの設定 (setEnabled) は変えずに、一時的に消す。地面の編集中は、上から広く見渡すので、遠くが霞むと敷いた所が見えない */
    setHidden(isHidden: boolean): void {
        this.isHidden = isHidden;
        this.show();
    }

    /** 設定で出していて、一時的に消してもいないときだけ、フォグを出す */
    private show(): void {
        // 値が変わると全部の材質を作り直すが、同じ値なら Babylon が何もしないので、毎回そのまま入れてよい
        this.scene.fogMode = this.isEnabled && !this.isHidden ? Scene.FOGMODE_LINEAR : Scene.FOGMODE_NONE;
    }
}
