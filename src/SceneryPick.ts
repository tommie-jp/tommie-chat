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
    /** アバターを隠しているので、薄く透かしている */
    isFaded?: boolean;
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
    const nearest = distanceToShape(local, shape);
    const isExact = nearest < Infinity;
    const distance = isExact ? nearest : Math.hypot(item.x - ray.origin.x, ray.origin.y, item.z - ray.origin.z);
    return { item, distance, isExact, height: shape.max.y * item.scale };
}

/**
 * eye から point を見たとき、飾りが間に入って隠すか。
 * isLoose なら、形そのものではなく、形を囲む箱が間に入るだけで隠すことにする
 */
export function hidesPoint(eye: Vector3, point: Vector3, item: SceneryItem, shape: PickShape, isLoose: boolean): boolean {
    const line = point.subtract(eye);
    const length = line.length();
    if (length === 0) return false;
    const local = toLocal(new Ray(eye, line.scaleInPlace(1 / length), length), item);
    return crossesBox(local, shape) && (isLoose || distanceToShape(local, shape) < Infinity);
}

/** ray が、その長さの内に、形を囲む箱を通るか。Ray.intersectsBoxMinMax は長さを見ないので、奥の箱にも当たってしまう */
function crossesBox({ origin, direction, length }: Ray, { min, max }: PickShape): boolean {
    let [enter, leave] = [0, length];
    for (const axis of ["x", "y", "z"] as const) {
        if (direction[axis] === 0) {
            if (origin[axis] < min[axis] || origin[axis] > max[axis]) return false;
            continue;
        }
        const [a, b] = [(min[axis] - origin[axis]) / direction[axis], (max[axis] - origin[axis]) / direction[axis]];
        enter = Math.max(enter, Math.min(a, b));
        leave = Math.min(leave, Math.max(a, b));
    }
    return enter <= leave;
}

/** 形に当たるまでの距離。ray の長さの内で当たらなければ Infinity */
function distanceToShape(local: Ray, { corners, indices }: PickShape): number {
    let nearest = Infinity;
    for (let i = 0; i < indices.length; i += 3) {
        const distance = local.intersectsTriangle(corners[indices[i]], corners[indices[i + 1]], corners[indices[i + 2]])?.distance ?? Infinity;
        if (distance >= 0 && distance < nearest) nearest = distance;
    }
    return nearest;
}

/** ray を、飾りの向き・大きさ・場所を取り除いた座標に直す。向きの長さを倍率で割るので、距離は元の座標のまま測れる */
function toLocal(ray: Ray, item: SceneryItem): Ray {
    const [sin, cos] = [Math.sin(item.rot), Math.cos(item.rot)];
    const turn = (x: number, y: number, z: number) => new Vector3(x * cos - z * sin, y, x * sin + z * cos).scaleInPlace(1 / item.scale);
    const { origin, direction } = ray;
    return new Ray(turn(origin.x - item.x, origin.y, origin.z - item.z), turn(direction.x, direction.y, direction.z), ray.length);
}
