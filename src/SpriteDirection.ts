import { worldDirToSpriteDir } from "../lib/babylon-rpgmaker-sprites/src/RpgMakerSpriteSheet";

/** 斜め 45 度の境目から、この角度 (ラジアン) を超えて外れるまでは、今の向きのままにする */
const KEEP_DIR_ANGLE = (10 * Math.PI) / 180;

/**
 * 進む向きから、絵の向き (0=下, 1=左, 2=右, 3=上) を決める。
 * 斜め 45 度では縦と横の成分が同じになり、計算の誤差だけで向きが毎フレーム入れ替わるので、境目の近くでは今の向きを保つ
 */
export function steadySpriteDir(currentDir: number, dx: number, dz: number, camAlpha: number): number {
    const isNearCurrent = [-KEEP_DIR_ANGLE, KEEP_DIR_ANGLE]
        .some((angle) => worldDirToSpriteDir(dx, dz, camAlpha + angle) === currentDir);
    return isNearCurrent ? currentDir : worldDirToSpriteDir(dx, dz, camAlpha);
}
