import { readFileSync } from "node:fs";
import { Color3, FreeCamera, InstancedMesh, MeshBuilder, NullEngine, Scene, StandardMaterial, Vector3, VertexBuffer, type Mesh } from "@babylonjs/core";
import "@babylonjs/loaders";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GroundTile, GroundTiles } from "../src/GroundTiles";
import { GroundTileView } from "../src/GroundTileView";

const mocks = vi.hoisted(() => ({ importMesh: vi.fn() }));
vi.mock("@babylonjs/core", async (load) => {
    const actual = await load<typeof import("@babylonjs/core")>();
    mocks.importMesh.mockImplementation(actual.ImportMeshAsync);
    return {
        ...actual,
        ImportMeshAsync: (url: string, scene: Scene) =>
            mocks.importMesh(new Uint8Array(readFileSync(`public${url}`)), scene, { pluginExtension: ".glb" }),
    };
});

const server = readFileSync("nakama/go_src/ground_tiles.go", "utf8");
/** サーバーの番号の表にある名前 */
const modelNames = [...new Set([...server.matchAll(/"(tile_\w+)"/g)].map(([, name]) => name))];
/** サーバーが決めている、細い道と川の形。open は、向き 0 のときに隣へつながる辺 (ビット 0 から 北・西・南・東) */
const shapes = [...server.matchAll(/\{"(\w+)", 0b([01]{4})\}/g)].map(([, name, open]) => ({ name, open: parseInt(open, 2) }));
/** サーバーが決めている、湖のタイルの形。wet は、向き 0 のときに水のある角 (ビット 0 から 北西・南西・南東・北東) */
const lakeShapes = [...readFileSync("nakama/go_src/ground_lake.go", "utf8").matchAll(/\{0b([01]{4}), "(\w+)"\}/g)]
    .map(([, wet, name]) => ({ name, wet: parseInt(wet, 2) }));
const SIZE = 4; // サーバーの groundTileSize と同じ
const BED_Y = 0.015;
const GRASS_Y = 0.03;
const ground = (...tiles: GroundTile[]): GroundTiles => ({ tileSize: SIZE, defaultTile: null, tiles });
const straight: GroundTile = { x: 0, z: 0, model: "tile_pathStraight", rot: 0 };

describe("GroundTileView", () => {
    let engine: NullEngine;
    let scene: Scene;
    beforeEach(() => {
        mocks.importMesh.mockClear();
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("cam", Vector3.Zero(), scene);
    });
    afterEach(() => { vi.restoreAllMocks(); engine.dispose(); });

    const view = () => new GroundTileView(scene, () => 1024);
    /** 敷いたタイルの頂点 (x, y, z) */
    const vertices = () => scene.meshes.flatMap((mesh) => {
        const data = mesh.getVerticesData(VertexBuffer.PositionKind)!;
        return Array.from({ length: data.length / 3 }, (_, i) => [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]]);
    });
    const range = (axis: number) => {
        const values = vertices().map((v) => v[axis]);
        return [Math.min(...values), Math.max(...values)];
    };
    /** (0, 0) に敷いたタイルの、道の底が届いている辺。ビット 0 から 北・西・南・東 */
    const openSides = () => {
        const isNearMiddle = (along: number) => Math.abs(along - SIZE / 2) < SIZE / 4;
        const bed = vertices().filter(([, y]) => y < BED_Y + 0.001);
        const sides = [
            bed.some(([x, , z]) => z === 0 && isNearMiddle(x)), bed.some(([x, , z]) => x === SIZE && isNearMiddle(z)),
            bed.some(([x, , z]) => z === SIZE && isNearMiddle(x)), bed.some(([x, , z]) => x === 0 && isNearMiddle(z)),
        ];
        return sides.reduce((open, isOpen, i) => open | (isOpen ? 1 << i : 0), 0);
    };

    test("サーバーの表にある 29 個すべてを、1 枚が tileSize マス四方になるように敷ける", async () => {
        expect(modelNames).toHaveLength(29);
        const warn = vi.spyOn(console, "warn");
        const tiles = view();
        for (const model of modelNames) {
            await tiles.set(ground({ x: 3, z: -2, model, rot: 1 }));
            expect([range(0), range(2)], model).toEqual([[12, 16], [-8, -4]]);
            const [low, high] = range(1);
            expect(low, model).toBeCloseTo(model === "tile_grass" ? GRASS_Y : BED_Y, 4);
            expect(high, model).toBeCloseTo(/^tile_(path|river)Open$/.test(model) ? BED_Y : GRASS_Y, 4); // 足元の印 (0.04) より低い
        }
        expect(warn).not.toHaveBeenCalled();
        expect(mocks.importMesh).toHaveBeenCalledTimes(1);
    });

    test("道と川の口は、サーバーが決めた形と向きのとおりの辺に出る", async () => {
        expect(shapes.map((shape) => shape.name)).toEqual(["Tile", "End", "Straight", "Bend", "Split", "Cross"]);
        const tiles = view();
        for (const kind of ["path", "river"]) {
            const closed = shapes.filter(({ name }) => name === "End").map(({ open }) => ({ name: "EndClosed", open })); // 川の端に使う。口は End と同じ
            for (const { name, open } of [...shapes, ...closed]) {
                for (let rot = 0; rot < 4; rot++) {
                    await tiles.set(ground({ x: 0, z: 0, model: `tile_${kind}${name}`, rot }));
                    const turned = (open >> rot | open << (4 - rot)) & 0b1111; // サーバーの turnGroundSides と同じ
                    expect(openSides(), `tile_${kind}${name} 向き ${rot}`).toBe(turned);
                }
            }
        }
    });

    test("湖のタイルの水は、サーバーが決めた形と向きのとおりの角に届き、川の口は岸のまん中に開く", async () => {
        expect(lakeShapes.map((shape) => shape.name)).toEqual(["Open", "CornerSmall", "Side", "SideOpen", "Corner"]);
        const tiles = view();
        const corners = [[SIZE, 0], [SIZE, SIZE], [0, SIZE], [0, 0]];
        for (const { name, wet } of lakeShapes) {
            for (let rot = 0; rot < 4; rot++) {
                await tiles.set(ground({ x: 0, z: 0, model: `tile_river${name}`, rot }));
                const bed = vertices().filter(([, y]) => y < BED_Y + 0.001);
                const found = corners.reduce((bits, [cx, cz], i) => bits | (bed.some(([x, , z]) => x === cx && z === cz) ? 1 << i : 0), 0);
                expect(found, `${name} 向き ${rot}`).toBe((wet >> rot | wet << (4 - rot)) & 0b1111);
                if (name === "SideOpen") expect(openSides() >> ((6 - rot) % 4) & 1, `向き ${rot}`).toBe(1); // 向き 0 では南
            }
        }
    });

    test("隣り合うタイルは、辺の形がぴったり合う", async () => {
        const tiles = view();
        const edge = async (tile: GroundTile, z: number) => {
            await tiles.set(ground(tile));
            return [...new Set(vertices().filter((v) => v[2] === z).map(([x, y]) => `${x},${y}`))].sort();
        };
        const bend: GroundTile = { x: 0, z: 1, model: "tile_pathBend", rot: 2 }; // 北と西へつながる
        expect(await edge(straight, SIZE)).toEqual(await edge(bend, SIZE));
        expect(await edge(straight, SIZE)).not.toHaveLength(0);
    });

    test("草は渡した地面の色で塗り、道の色は変えない", async () => {
        const colorsOf = async (tiles: GroundTileView) => {
            await tiles.set(ground(straight));
            const data = scene.meshes[0].getVerticesData(VertexBuffer.ColorKind)!;
            return [...new Set(Array.from({ length: data.length / 4 }, (_, i) => Color3.FromArray(data, i * 4).toHexString().toLowerCase()))].sort();
        };
        const original = await colorsOf(view());
        expect(original).toContain("#6cbf55"); // GLB の草の色
        scene.meshes[0].dispose();
        const painted = await colorsOf(new GroundTileView(scene, () => 1024, "#112233"));
        expect(painted).toEqual(original.map((color) => (color === "#6cbf55" ? "#112233" : color)).sort());
    });

    test("チャンクごとに 1 つのメッシュにまとめ、クリックは下の地面へ通す", async () => {
        await view().set(ground(straight, { ...straight, z: 3 }, { ...straight, x: 3, rot: 1 }, { ...straight, z: 4 }, { ...straight, x: -1 }));
        expect(scene.meshes).toHaveLength(3); // (0, 0) のチャンクに 3 枚、南と東のチャンクに 1 枚ずつ
        for (const mesh of scene.meshes) {
            expect(mesh.material).toBeInstanceOf(StandardMaterial);
            expect((mesh.material as StandardMaterial).disableLighting).toBe(true); // 画面いっぱいに描くので、光の計算を省く
            expect(mesh.isPickable).toBe(false);
        }
        expect(scene.materials).toHaveLength(1);
    });

    test("表を上に向ける", async () => {
        await view().set(ground({ ...straight, rot: 3 }));
        const [mesh, plane] = [scene.meshes[0] as Mesh, MeshBuilder.CreateGround("plane", {}, scene)];
        const faces = (m: Mesh) => {
            const [p, n, idx] = [m.getVerticesData(VertexBuffer.PositionKind)!, m.getVerticesData(VertexBuffer.NormalKind)!, m.getIndices()!];
            const at = (data: ArrayLike<number>, i: number) => new Vector3(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
            const sides = new Set<number>();
            for (let i = 0; i < idx.length; i += 3) {
                const face = Vector3.Cross(at(p, idx[i + 1]).subtract(at(p, idx[i])), at(p, idx[i + 2]).subtract(at(p, idx[i])));
                sides.add(Math.sign(Vector3.Dot(face, at(n, idx[i]))));
            }
            sides.delete(0); // 元の素材にある、つぶれた三角形
            return [...sides];
        };
        expect(faces(mesh)).toEqual(faces(plane)); // Babylon.js が作る地面と同じ巻き方
        const normals = mesh.getVerticesData(VertexBuffer.NormalKind)!;
        expect(Array.from(normals).filter((_, i) => i % 3 === 1).every((y) => y > 0)).toBe(true);
    });

    test("知らない名前は警告して飛ばし、空にすると消える", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const tiles = view();
        await tiles.set(ground({ ...straight, model: "tile_nothing" }, straight));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(scene.meshes).toHaveLength(1);
        await tiles.set(ground());
        expect(scene.meshes).toHaveLength(0);
    });

    test("敷く物がなければ読み込まず、読めなければ次にやり直す", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const tiles = view();
        await tiles.set(ground());
        expect(mocks.importMesh).not.toHaveBeenCalled();
        mocks.importMesh.mockRejectedValueOnce(new Error("404"));
        await tiles.set(ground(straight));
        expect(warn).toHaveBeenCalledTimes(1);
        await tiles.set(ground(straight));
        expect(scene.meshes).toHaveLength(1);
    });

    test("読み込みを待つ間に空になったら、敷かない", async () => {
        const tiles = view();
        await Promise.all([tiles.set(ground(straight)), tiles.set(ground())]);
        expect(scene.meshes).toHaveLength(0);
    });

    describe("デフォルトのタイル", () => {
        const setup = async (defaultTile: string, tiles: GroundTile[] = [], roomSize = 1024) => {
            const tileView = new GroundTileView(scene, () => roomSize);
            await tileView.set({ tileSize: SIZE, defaultTile, tiles });
            return tileView;
        };
        const layers = () => scene.meshes.filter((mesh) => mesh.name === "groundDefault");
        /** デフォルトのタイルを敷いてある位置 (タイルの番地)。草のタイルは 1 枚 4 頂点で、平均がまん中になる */
        const filled = () => layers().flatMap((mesh) => {
            const data = mesh.getVerticesData(VertexBuffer.PositionKind)!;
            const center = (at: number, offset: number) => Math.floor((data[at] + data[at + 3] + data[at + 6] + data[at + 9]) / 4 / SIZE + offset / SIZE);
            return Array.from({ length: data.length / 12 }, (_, i) => `${center(i * 12, mesh.position.x)},${center(i * 12 + 2, mesh.position.z)}`);
        });

        test("何も敷いていない部屋でも、ローポリモデルを全面に敷き詰める", async () => {
            await setup("tile_grass");
            const tiles = new Set(filled());
            expect(filled()).toHaveLength(256 * 256);
            expect(tiles.size).toBe(256 * 256);
            for (const corner of ["-128,-128", "127,127", "0,0"]) expect(tiles).toContain(corner);
            expect(layers()).toHaveLength(64);
            expect(layers().every((mesh) => !mesh.isPickable)).toBe(true);
        });

        test("同じ形の区画は 1 つの形を使い回し、区画ごとの範囲で画面の外を省ける", async () => {
            await setup("tile_grass", [straight]);
            expect(layers().filter((mesh) => mesh instanceof InstancedMesh)).toHaveLength(63); // 残りは、道のある区画
            // 複製の元の形は、どの区画にも置かず、それ自体は描かない
            const source = scene.getMeshByName("groundDefaultSource")!;
            expect([source.isVisible, source.isPickable]).toEqual([false, false]);
            for (const mesh of layers()) {
                const { minimumWorld, maximumWorld } = mesh.getBoundingInfo().boundingBox;
                expect([maximumWorld.x - minimumWorld.x, maximumWorld.z - minimumWorld.z]).toEqual([128, 128]);
            }
        });

        test("平らでないモデルも、そのままの形で敷き詰める", async () => {
            await setup("tile_pathTile", [], 32);
            expect(layers()[0].getTotalVertices()).toBe(8 * 8 * 116);
        });

        test("草の濃さを 1 枚おきに変えた市松模様にし、道の両脇の草や、使い回す区画どうしでもつながる", async () => {
            const tileView = new GroundTileView(scene, () => 1024, "#a2d897");
            await tileView.set({ tileSize: SIZE, defaultTile: "tile_grass", tiles: [straight, { ...straight, z: 1 }] });
            const seen = new Map<string, Set<number>>(); // 草の色ごとの、番地の和の偶奇
            for (const mesh of scene.meshes) {
                const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
                const colors = mesh.getVerticesData(VertexBuffer.ColorKind)!;
                for (let face = 0, idx = mesh.getIndices()!; face < idx.length; face += 3) { // 辺の上の頂点はどちらの番地か決まらないので、面の中心で見る
                    const corners = [idx[face], idx[face + 1], idx[face + 2]];
                    const tileAt = (axis: number, offset: number) => Math.floor((corners.reduce((sum, i) => sum + positions[i * 3 + axis], 0) / 3 + offset) / SIZE);
                    const color = Color3.FromArray(colors, corners[0] * 4).toHexString().toLowerCase();
                    const parity = Math.abs(tileAt(0, mesh.position.x) + tileAt(2, mesh.position.z)) % 2;
                    seen.set(color, (seen.get(color) ?? new Set()).add(parity));
                }
            }
            const darker = Color3.FromHexString("#a2d897").scale(0.96).toHexString().toLowerCase();
            expect([...seen.get("#a2d897")!]).toEqual([0]);
            expect([...seen.get(darker)!]).toEqual([1]);
        });

        test("別のタイルを敷いた所は空ける", async () => {
            await setup("tile_grass", [straight, { ...straight, x: -3, z: 2 }]);
            expect(filled()).toHaveLength(256 * 256 - 2);
            expect(filled()).not.toContain("0,0");
            expect(filled()).not.toContain("-3,2");
        });

        test("敷いたタイルの草と同じ高さにし、境目のすき間から背景が見えないようにする", async () => {
            await setup("tile_grass", [straight]);
            const tops = scene.meshes.map((mesh) => mesh.getBoundingInfo().boundingBox.maximumWorld.y);
            expect(new Set(tops.map((y) => y.toFixed(4)))).toEqual(new Set([GRASS_Y.toFixed(4)]));
        });

        test("小さい部屋では、部屋の外に敷かない", async () => {
            await setup("tile_grass", [], 32);
            expect(filled()).toHaveLength(8 * 8);
            expect(filled()).toContain("-4,-4");
            expect(filled()).not.toContain("4,0");
        });

        test("敷き詰めている間だけ、下の平面を描かなくてよいと知らせる", async () => {
            const onCover = vi.fn();
            const tileView = new GroundTileView(scene, () => 32, undefined, onCover);
            await tileView.set({ tileSize: SIZE, defaultTile: "tile_grass", tiles: [] });
            expect(onCover).toHaveBeenLastCalledWith(true);
            await tileView.set(ground(straight)); // 敷いたタイルだけで、すき間がある
            expect(onCover).toHaveBeenLastCalledWith(false);
            await tileView.set({ tileSize: SIZE, defaultTile: "tile_grass", tiles: [] });
            await tileView.set(ground());
            expect(onCover).toHaveBeenLastCalledWith(false);
        });

        test("部屋を出ると消え、知らない名前なら警告して敷かない", async () => {
            const tileView = await setup("tile_grass");
            await tileView.set(ground());
            expect(layers()).toHaveLength(0);
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            await tileView.set({ tileSize: SIZE, defaultTile: "tile_nothing", tiles: [] });
            expect(layers()).toHaveLength(0);
            expect(warn).toHaveBeenCalledTimes(1);
        });
    });

    describe("変わった所だけを作り直す (patch)", () => {
        const grassRoom = (...tiles: GroundTile[]): GroundTiles => ({ tileSize: SIZE, defaultTile: "tile_grass", tiles });
        const far: GroundTile = { x: 100, z: -90, model: "tile_riverStraight", rot: 1 }; // straight とは別のチャンク、別の草の区画
        const drawn = () => scene.meshes.filter((mesh) => mesh.name !== "groundDefaultSource");
        /** 描く物の全部の頂点 (部屋の中の位置)。作り方が違っても、同じ地面なら同じになる */
        const snapshot = (of: Scene = scene) => of.meshes.filter((mesh) => mesh.name !== "groundDefaultSource").flatMap((mesh) => {
            const data = (mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh).getVerticesData(VertexBuffer.PositionKind)!;
            return Array.from({ length: data.length / 3 }, (_, i) =>
                [data[i * 3] + mesh.position.x, data[i * 3 + 1], data[i * 3 + 2] + mesh.position.z].map((v) => v.toFixed(3)).join(","));
        }).sort();
        /** 同じ地面を、別の場面に最初から作ったときの頂点 */
        const fresh = async (ground: GroundTiles, roomSize = 1024) => {
            const other = new Scene(engine);
            await new GroundTileView(other, () => roomSize).set(ground);
            const vertices = snapshot(other);
            other.dispose();
            return vertices;
        };

        test("タイルを足すと、そのチャンクと草の区画だけを作り直し、ほかのメッシュには触らない", async () => {
            const tileView = view();
            await tileView.set(grassRoom(straight, far));
            const before = new Set(drawn());
            const added: GroundTile = { ...straight, x: 1 };
            const ground = grassRoom(straight, far, added);
            expect(tileView.patch(ground, [added])).toBeUndefined(); // 待たずに、その場で作り直す

            const kept = drawn().filter((mesh) => before.has(mesh));
            const made = drawn().filter((mesh) => !before.has(mesh));
            expect([...before].filter((mesh) => mesh.isDisposed()).map((mesh) => mesh.name).sort()).toEqual(["groundDefault", "groundTiles"]);
            expect(made.map((mesh) => mesh.name).sort()).toEqual(["groundDefault", "groundTiles"]);
            expect(kept).toHaveLength(before.size - 2);
            expect(mocks.importMesh).toHaveBeenCalledTimes(1); // GLB は読み直さない
            expect(snapshot()).toEqual(await fresh(ground));
        });

        test("チャンクの境目をまたいで変わったら、両方のチャンクを作り直す", async () => {
            const tileView = view();
            const edge: GroundTile = { ...straight, x: 3 }; // チャンク (4×4 枚) の端
            await tileView.set(grassRoom(edge));
            const next: GroundTile = { ...straight, x: 4 };
            const ground = grassRoom({ ...edge, model: "tile_pathEnd" }, next);
            tileView.patch(ground, [edge, next]);
            expect(scene.meshes.filter((mesh) => mesh.name === "groundTiles")).toHaveLength(2);
            expect(snapshot()).toEqual(await fresh(ground));
        });

        test("全部が草の区画に道を敷き、また消しても、ほかの区画の草は消えない", async () => {
            const tileView = view();
            await tileView.set(grassRoom());
            const instances = () => drawn().filter((mesh) => mesh instanceof InstancedMesh);
            expect(instances()).toHaveLength(64);

            tileView.patch(grassRoom(straight), [straight]);
            expect(instances()).toHaveLength(63);
            expect(drawn().filter((mesh) => mesh.name === "groundDefault" && !(mesh instanceof InstancedMesh))[0].getTotalVertices()).toBe((32 * 32 - 1) * 4);
            expect(snapshot()).toEqual(await fresh(grassRoom(straight)));

            tileView.patch(grassRoom(), [straight]);
            expect(instances()).toHaveLength(64); // 全部が草に戻った区画は、複製に戻す
            expect(drawn().some((mesh) => mesh.isDisposed())).toBe(false);
            expect(scene.meshes.filter((mesh) => mesh.name === "groundTiles")).toHaveLength(0); // タイルのなくなったチャンクは消す
            expect(snapshot()).toEqual(await fresh(grassRoom()));
        });

        test("何度も足したり消したりした結果が、最初から作った地面と同じになる", async () => {
            const tileView = view();
            const tiles = new Map<string, GroundTile>();
            await tileView.set(grassRoom());
            let seed = 7;
            const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
            const names = ["tile_pathStraight", "tile_pathBend", "tile_riverEndClosed", "tile_pathCross"];
            for (let step = 0; step < 60; step++) {
                const changed = Array.from({ length: 1 + random(3) }, () => ({ x: random(12) - 6 + (random(2) ? 0 : 60), z: random(12) - 6 }));
                for (const at of changed) {
                    const key = `${at.x},${at.z}`;
                    if (random(3) === 0) tiles.delete(key);
                    else tiles.set(key, { ...at, model: names[random(names.length)], rot: random(4) });
                }
                tileView.patch(grassRoom(...tiles.values()), changed);
            }
            expect(snapshot()).toEqual(await fresh(grassRoom(...tiles.values())));
        });

        test("全部を作っている途中に届いたら、届いた地面で全部を作り直す", async () => {
            const tileView = view();
            const setting = tileView.set(grassRoom(straight));
            const ground = grassRoom(straight, far);
            await Promise.all([setting, tileView.patch(ground, [far])]);
            expect(snapshot()).toEqual(await fresh(ground));
        });

        test("部屋の大きさが変わっていたら、全部を作り直す", async () => {
            let roomSize = 1024;
            const tileView = new GroundTileView(scene, () => roomSize);
            await tileView.set(grassRoom(straight));
            roomSize = 32;
            const ground = grassRoom(straight, { ...straight, x: 1 });
            await tileView.patch(ground, [{ x: 1, z: 0 }]);
            expect(snapshot()).toEqual(await fresh(ground, 32));
        });

        test("部屋を出た後に届いても、何も作らない", async () => {
            const tileView = view();
            await tileView.set(grassRoom(straight));
            await tileView.set(ground());
            await tileView.patch(ground(), [straight]);
            expect(scene.meshes).toHaveLength(0);
        });
    });
});
