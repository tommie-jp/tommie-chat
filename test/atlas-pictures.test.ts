import { describe, expect, test } from "vitest";
import { pictureKey, readAtlasPictures } from "../src/AtlasPictures";
import { ATLAS_PATH_MODELS, GRASS_RECT, pathRect } from "../src/GroundAtlas";
import { atlasReader, turnClockwise } from "./lib/atlas";

const CELLS = 4;

describe("readAtlasPictures", () => {
    const pictures = readAtlasPictures(atlasReader(), CELLS);
    const ratios = (model: string, rot: number) => [...pictures.coverage.get(pictureKey(model, rot))!].map((ratio) => Math.round(ratio * 100) / 100);

    test("絵を貼る道の全部を、向きごとに読み取る", () => {
        expect(pictures.coverage.size).toBe(ATLAS_PATH_MODELS.length * 4);
        expect([...pictures.coverage.values()].every((picture) => picture.length === CELLS * CELLS)).toBe(true);
    });

    test("道の色は、土だけの絵の色", () => {
        const [r, g, b] = [(pictures.dirt >> 16) & 0xff, (pictures.dirt >> 8) & 0xff, pictures.dirt & 0xff];
        const [dr, dg, db] = atlasReader()(pathRect("tile_pathOpen", 0));
        for (const [mean, pixel] of [[r, dr], [g, dg], [b, db]]) expect(Math.abs(mean - pixel)).toBeLessThan(16);
        expect(r).toBeGreaterThan(b); // 土は黄色っぽく、青が弱い
    });

    test("土だけの絵は、全部のマスが道", () => {
        expect(ratios("tile_pathOpen", 0)).toEqual(Array(16).fill(1));
    });

    test("まっすぐな道は、タイルのまん中を通る細い線で、両側は草", () => {
        const straight = ratios("tile_pathStraight", 0);
        const crossed = ratios("tile_pathStraight", 1);
        const lines = [straight, crossed].map((picture) => {
            const rows = [0, 1, 2, 3].map((row) => picture.slice(row * 4, row * 4 + 4).reduce((a, b) => a + b, 0));
            const columns = [0, 1, 2, 3].map((column) => [0, 1, 2, 3].reduce((sum, row) => sum + picture[row * 4 + column], 0));
            return { rows, columns };
        });
        // 片方は南北、もう片方は東西に通る。通る向きには 4 マスとも同じだけ道があり、横切る向きには、端の 2 マスに道がない
        const isNorthSouth = ({ columns }: typeof lines[number]) => columns[0] === 0 && columns[3] === 0 && columns[1] > 1 && columns[2] > 1;
        const isEastWest = ({ rows }: typeof lines[number]) => rows[0] === 0 && rows[3] === 0 && rows[1] > 1 && rows[2] > 1;
        expect([isNorthSouth(lines[0]), isEastWest(lines[0])].filter(Boolean)).toHaveLength(1);
        expect(isNorthSouth(lines[0])).toBe(isEastWest(lines[1]));
    });

    test.each(["tile_pathEnd", "tile_pathBend", "tile_pathSplit", "tile_pathSide", "tile_pathCorner"])("%s は、向きが 1 つ進むと、西の辺が北へ回る", (model) => {
        /** 2 枚の絵の、いちばん違うマスの差。絵は手で描いてあるので、回しても少しは違う */
        const gap = (a: Float32Array, b: Float32Array) => Math.max(...a.map((ratio, at) => Math.abs(ratio - b[at])));
        for (let rot = 0; rot < 4; rot++) {
            const turned = turnClockwise(pictures.coverage.get(pictureKey(model, rot))!, CELLS);
            expect(gap(pictures.coverage.get(pictureKey(model, (rot + 1) % 4))!, turned)).toBeLessThan(0.25);
            expect(gap(pictures.coverage.get(pictureKey(model, (rot + 3) % 4))!, turned)).toBeGreaterThan(0.5); // 逆へは回らない
        }
    });

    test("草の絵と道の絵は、同じ大きさの四角", () => {
        expect(pathRect("tile_pathTile", 0).size).toBe(GRASS_RECT.size);
    });
});
