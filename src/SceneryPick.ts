import { Ray, Vector3 } from "@babylonjs/core";
import type { SceneryItem } from "./ScenerySystem";

/** 光線を当てるための、1 種類の飾りの形 (倍率 1 のとき) */
export interface PickShape {
    corners: readonly Vector3[];
    /** 3 つずつで 1 枚の三角形 */
    indices: readonly number[];
    min: Vector3;
    max: Vector3;
}

/** 光線に当たった飾り */
export interface SceneryHit {
    item: SceneryItem;
    distance: number;
    /** 形そのものに当たった。false なら、形を囲む箱にだけ当たった */
    isExact: boolean;
    /** 飾りの高さ (マス) */
    height: number;
    /** もう自分の札を出している */
    isLabeled?: boolean;
}

/** 鍵や金貨のように薄い物も選べるよう、囲む箱に足す幅 (マス) */
const BOX_MARGIN = 0.1;

/** 部品 (材質ごとのメッシュ) をまとめて、1 つの形にする */
export function createPickShape(parts: readonly { positions: ArrayLike<number>; indices: ArrayLike<number> }[]): PickShape {
    const corners: Vector3[] = [];
    const indices: number[] = [];
    for (const part of parts) {
        const first = corners.length;
        for (let i = 0; i < part.positions.length; i += 3) corners.push(Vector3.FromArray(part.positions, i));
        for (let i = 0; i < part.indices.length; i++) indices.push(first + part.indices[i]);
    }
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const corner of corners) {
        min.minimizeInPlace(corner);
        max.maximizeInPlace(corner);
    }
    return { corners, indices, min, max };
}

/** ray に当たった、いちばん手前の飾り。thin instance や 1 つにまとめたメッシュでも、どの 1 個かが分かる */
export function pickItem(ray: Ray, items: readonly SceneryItem[], shapeOf: (item: SceneryItem) => PickShape | undefined): SceneryHit | null {
    return nearestHit(items.map((item) => {
        const shape = shapeOf(item);
        return shape ? hitItem(ray, item, shape) : null;
    }));
}

/** いちばん手前。箱にだけ当たった物より、形に当たった物を優先する */
export function nearestHit(hits: readonly (SceneryHit | null)[]): SceneryHit | null {
    let best: SceneryHit | null = null;
    for (const hit of hits) {
        if (!hit) continue;
        const isBetter = !best || (hit.isExact === best.isExact ? hit.distance < best.distance : hit.isExact);
        if (isBetter) best = hit;
    }
    return best;
}

function hitItem(ray: Ray, item: SceneryItem, shape: PickShape): SceneryHit | null {
    const local = toLocal(ray, item);
    if (!local.intersectsBoxMinMax(shape.min, shape.max, BOX_MARGIN / item.scale)) return null;
    let nearest = Infinity;
    for (let i = 0; i < shape.indices.length; i += 3) {
        const [a, b, c] = [shape.corners[shape.indices[i]], shape.corners[shape.indices[i + 1]], shape.corners[shape.indices[i + 2]]];
        const distance = local.intersectsTriangle(a, b, c)?.distance ?? Infinity;
        if (distance >= 0 && distance < nearest) nearest = distance;
    }
    const isExact = nearest < Infinity;
    const distance = isExact ? nearest : Math.hypot(item.x - ray.origin.x, ray.origin.y, item.z - ray.origin.z);
    return { item, distance, isExact, height: shape.max.y * item.scale };
}

/** ray を、飾りの向き・大きさ・場所を取り除いた座標に直す。向きの長さを倍率で割るので、距離は元の座標のまま測れる */
function toLocal(ray: Ray, item: SceneryItem): Ray {
    const [sin, cos] = [Math.sin(item.rot), Math.cos(item.rot)];
    const turn = (x: number, y: number, z: number) => new Vector3(x * cos - z * sin, y, x * sin + z * cos).scaleInPlace(1 / item.scale);
    const { origin, direction } = ray;
    return new Ray(turn(origin.x - item.x, origin.y, origin.z - item.z), turn(direction.x, direction.y, direction.z), ray.length);
}
