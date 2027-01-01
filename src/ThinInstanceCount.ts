import type { Mesh } from "@babylonjs/core";

/**
 * thin instance で描く個数を変える。
 * Babylon.js は 0 個のとき、複製の元にしたメッシュそのものを原点に 1 個描くので、0 個なら隠す
 */
export function setThinInstanceCount(source: Mesh, count: number): void {
    source.thinInstanceCount = count;
    source.isVisible = count > 0;
}
