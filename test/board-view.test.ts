import { readFileSync } from "node:fs";
import { FreeCamera, NullEngine, Ray, Scene, StandardMaterial, Texture, Vector3, type Mesh } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BoardView, boardTopShape, isReadingSide } from "../src/BoardView";
import type { SceneryItem } from "../src/ScenerySystem";
import { FADED_VISIBILITY, SeeThroughView } from "../src/SeeThroughView";
import { rasterizeTopView } from "../src/TopView";

const board: SceneryItem = { kind: "board", x: 10, z: -10, rot: 0, scale: 1, color: "#ffffff", text: "plaza" };

describe("BoardView", () => {
    let engine: NullEngine;
    let scene: Scene;
    let lang: string;
    let view: BoardView;
    const redraw = vi.fn();
    beforeEach(() => {
        redraw.mockReset();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", new Vector3(10, 4, -25), scene);
        lang = "ja";
        view = new BoardView(scene, ({ text }) => `${lang}:${text}`, () => {
            const texture = new Texture(null, scene);
            texture.clone = () => texture;
            return { texture, redraw };
        });
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const papers = () => scene.meshes.filter(({ name }) => name === "boardPaper") as Mesh[];
    const rayFrom = (from: Vector3, to: Vector3) => new Ray(from, to.subtract(from).normalize(), 100);

    test("近づかなくても文を書いておき、言語を切り替えたときだけ書き直す", () => {
        view.set([board]);
        scene.render();
        scene.render();
        expect(redraw.mock.calls).toEqual([["ja:plaza"]]);
        lang = "en";
        scene.render();
        scene.render();
        expect(redraw.mock.calls).toEqual([["ja:plaza"], ["en:plaza"]]);
    });

    test("向き 0 では、文の側が北 (-Z) を向く。板より手前に紙がある", () => {
        view.set([board]);
        const [wood, paper] = view.takeOut(board);
        paper.computeWorldMatrix(true);
        wood.computeWorldMatrix(true);
        const normal = paper.getFacetNormal(0);
        expect(normal.z).toBeCloseTo(-1);
        const paperZ = paper.getBoundingInfo().boundingBox.centerWorld.z;
        expect(paperZ).toBeLessThan(board.z - 0.08);
        expect(paper.getBoundingInfo().boundingBox.minimumWorld.y).toBeGreaterThan(0.9);
    });

    test("幅は、サーバーが空けている幅に収まる", () => {
        const half = Number(readFileSync("nakama/go_src/rpg_map_places.go", "utf8").match(/boardHalfWidth = ([\d.]+)/)![1]);
        view.set([board]);
        const { min, max } = view.shapeOf()!;
        expect(Math.max(-min.x, max.x)).toBeLessThanOrEqual(half);
        expect(Math.max(-min.x, max.x)).toBeGreaterThan(half - 0.2);
    });

    test("板を指すと選べ、足元の隙間や外れた所では選べない", () => {
        view.set([board]);
        const eye = new Vector3(10, 4, -25);
        expect(view.pick(rayFrom(eye, new Vector3(11, 2.6, -10)))).toMatchObject({ item: board, isExact: true });
        expect(view.pick(rayFrom(eye, new Vector3(10, 0.3, -10)))?.isExact ?? false).toBe(false);
        expect(view.pick(rayFrom(eye, new Vector3(20, 2.6, -10)))).toBeNull();
    });

    test("部屋を移ったら、板を残さない", () => {
        view.set([board]);
        const before = papers().length;
        view.set([]);
        expect([before, scene.meshes.length]).toEqual([1, 0]);
        expect(view.pick(rayFrom(new Vector3(10, 4, -25), new Vector3(10, 2.6, -10)))).toBeNull();
    });

    test("アバターが裏に隠れると透け、透けても同じ文の絵を使う", async () => {
        let player = new Vector3(10, 0, -15);
        vi.spyOn(engine, "getDeltaTime").mockReturnValue(50);
        const seeThrough = new SeeThroughView(scene, view, () => player);
        await seeThrough.set([board]);
        const paper = papers()[0];
        const texture = (paper.material as StandardMaterial).diffuseTexture;
        const render = () => { for (let i = 0; i < 20; i++) scene.render(); };
        render();
        expect(paper.visibility).toBe(1);
        player = new Vector3(10, 0, -8);
        render();
        expect(paper.visibility).toBe(FADED_VISIBILITY);
        expect((paper.material as StandardMaterial).diffuseTexture).toBe(texture);
        const ray = rayFrom(new Vector3(10, 4, -25), new Vector3(10, 2.6, -10));
        expect(seeThrough.pick(ray)?.isFaded).toBe(true);
        // 透けている間に読み直しても、材質が増えていかない
        const before = scene.materials.length;
        for (let i = 0; i < 3; i++) {
            await seeThrough.set([{ ...board }]);
            render();
        }
        expect(scene.materials.length).toBe(before);
        player = new Vector3(10, 0, -15);
        render();
        expect(papers()[0].visibility).toBe(1);
        expect(seeThrough.pick(ray)?.isFaded).toBe(false);
    });

    test("表と裏を見分ける。文を隠さないよう、名前の札は出さない", () => {
        view.set([board]);
        const center = new Vector3(10, 2.6, -10);
        const [front, back] = [rayFrom(new Vector3(8, 4, -25), center), rayFrom(new Vector3(8, 4, 5), center)];
        expect([isReadingSide(board, front), isReadingSide(board, back)]).toEqual([true, false]);
        const turned = { ...board, rot: Math.PI - 0.3 };
        expect([isReadingSide(turned, front), isReadingSide(turned, back)]).toEqual([false, true]);
        expect(view.pick(front)?.isLabeled).toBe(true);
    });
});

describe("boardTopShape", () => {
    test("上から見ると、雨よけの屋根が板と柱を隠す。幅は約 8 マスで、奥行きは 1 マスに満たない", () => {
        const sprite = rasterizeTopView(boardTopShape(), { relief: 0 });
        expect(sprite.maxX - sprite.minX).toBeCloseTo(7.9);
        expect(sprite.maxZ - sprite.minZ).toBeCloseTo(0.8);
        const roof = sprite.pixels[sprite.cells * (sprite.cells / 2) + sprite.cells / 2];
        expect(roof).toBe(0xff23446b); // 暗い木の色 #6b4423
        expect([...sprite.pixels].every((pixel) => pixel === roof)).toBe(true);
    });
});
