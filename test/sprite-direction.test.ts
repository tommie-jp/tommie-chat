import { describe, expect, test } from "vitest";
import { worldDirToSpriteDir } from "../lib/babylon-rpgmaker-sprites/src/RpgMakerSpriteSheet";
import { steadySpriteDir } from "../src/SpriteDirection";

const DEG = Math.PI / 180;
const FRAMES = 600;
/** 1 フレームの歩幅。実際の画面と同じく、フレームごとに少し変える */
const stepOf = (frame: number): number => 0.07 + (frame % 7) * 0.001;

type PickDir = (current: number, dx: number, dz: number, camAlpha: number) => number;

/** heading の向きへまっすぐ歩き、絵の向きが変わった回数を数える。GameScene と同じく、移動量は前の位置との差から出す */
function countTurns(pickDir: PickDir, heading: number, camAlpha: number, wobble = 0): number {
    let x = 0.5, z = 7.3, turns = 0;
    let dir = pickDir(0, Math.sin(heading), Math.cos(heading), camAlpha);
    for (let i = 0; i < FRAMES; i++) {
        const angle = heading + (i % 2 === 0 ? wobble : -wobble);
        const nextX = x + Math.sin(angle) * stepOf(i), nextZ = z + Math.cos(angle) * stepOf(i);
        const next = pickDir(dir, nextX - x, nextZ - z, camAlpha);
        if (next !== dir) turns++;
        dir = next;
        x = nextX;
        z = nextZ;
    }
    return turns;
}

const DIAGONALS = [45, 135, 225, 315];
const CAMERAS = [-90, 0, 30, 117];

describe("steadySpriteDir", () => {
    test("前の向きを見ない決め方では、斜め 45 度で向きが何度も入れ替わる (直す前の不具合)", () => {
        const pickDir: PickDir = (_current, dx, dz, camAlpha) => worldDirToSpriteDir(dx, dz, camAlpha);
        const turns = CAMERAS.flatMap((camera) => DIAGONALS.map((d) => countTurns(pickDir, (d - camera) * DEG, camera * DEG)));
        expect(Math.max(...turns)).toBeGreaterThan(100);
    });

    test.each(CAMERAS)("カメラが %d 度のとき、画面の斜め 45 度に歩いても、向きが入れ替わらない", (camera) => {
        for (const diagonal of DIAGONALS) {
            expect(countTurns(steadySpriteDir, (diagonal - camera) * DEG, camera * DEG)).toBe(0);
        }
    });

    test("斜めの進む向きが数度ゆれても、向きが入れ替わらない", () => {
        for (const diagonal of DIAGONALS) {
            expect(countTurns(steadySpriteDir, diagonal * DEG, -90 * DEG, 5 * DEG)).toBe(0);
        }
    });

    test("上下左右へ進むときは、どの向きからでもすぐに変わる", () => {
        for (const current of [0, 1, 2, 3]) {
            for (const heading of [0, 90, 180, 270]) {
                const dx = Math.sin(heading * DEG), dz = Math.cos(heading * DEG);
                expect(steadySpriteDir(current, dx, dz, -90 * DEG)).toBe(worldDirToSpriteDir(dx, dz, -90 * DEG));
            }
        }
    });

    test("斜めから十分に外れたら、近いほうの向きに変わる", () => {
        for (const heading of [30, 60, 120, 150, 210, 240, 300, 330]) {
            const dx = Math.sin(heading * DEG), dz = Math.cos(heading * DEG);
            for (const current of [0, 1, 2, 3]) {
                expect(steadySpriteDir(current, dx, dz, -90 * DEG)).toBe(worldDirToSpriteDir(dx, dz, -90 * DEG));
            }
        }
    });
});
