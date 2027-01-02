import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placeAbove, placeBeside, placeCentered } from "../src/DevHoverInfo";
import { aiNpcRows, formatElapsed, otherAvatarRows, playerRows, sceneryRows, treasureRows, zombieRows, type InfoRow } from "../src/DevInfo";
import type { SceneryItem } from "../src/ScenerySystem";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => "ja", setItem: () => {} })); // i18n が読み込み時に使う

const WORLD = 100;
const valueOf = (rows: readonly InfoRow[], value: string): string | undefined => rows.find(([, v]) => v === value)?.[0];
const values = (rows: readonly InfoRow[]): string[] => rows.map(([, value]) => value);

describe("formatElapsed", () => {
    const now = Date.parse("2027-01-02T12:00:00Z");

    it("時間・分・秒で出し、24 時間を超えても時間で数える", () => {
        expect(formatElapsed("2027-01-02T10:57:57Z", now)).toBe("1:02:03");
        expect(formatElapsed("2027-01-01T11:00:00Z", now)).toBe("25:00:00");
    });

    it("端末の時計が遅れていても負にせず、読めない時刻は - にする", () => {
        expect(formatElapsed("2027-01-02T12:00:05Z", now)).toBe("0:00:00");
        expect(formatElapsed("", now)).toBe("-");
    });
});

describe("情報の行", () => {
    beforeEach(() => { vi.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") }); });
    afterEach(() => { vi.useRealTimers(); });

    it("プレイヤーは、リストの項目をすべて出す", () => {
        const player = { username: "u1", displayName: "名前", userId: "uuid-1", sessionId: "sid-1", channel: "match", matchId: "m-1", roomName: "広場", loginTime: "2027-01-02T11:00:00Z" };
        const rows = playerRows(player, { x: 1.25, z: -3 }, WORLD);
        for (const value of ["u1", "名前", "uuid-1", "sid-1", "match", "m-1", "広場", "1:00:00"]) expect(values(rows)).toContain(value);
        expect(values(rows)).toContain("1.25, -3.00 (51, 47)");
        expect(rows.some(([label]) => label.includes("{tz}"))).toBe(false);
    });

    it("ログイン時刻がまだ届いていなければ - にする", () => {
        const rows = playerRows({ username: "", displayName: "", userId: "", sessionId: "", channel: "", matchId: "", roomName: "", loginTime: "" }, { x: 0, z: 0 }, WORLD);
        expect(rows.filter(([, value]) => value === "-")).toHaveLength(3); // MatchID・ログイン時間・ログイン時刻
    });

    it("NPC とゾンビと宝箱は、ID と中の値を出す", () => {
        const npc = { id: "npc:shiro", name: "シロ", callName: "しろ", x: 0, z: 0, radius: 5, textureUrl: "/a.png", charCol: 1, charRow: 2 };
        expect(values(aiNpcRows(npc, npc, WORLD))).toEqual(expect.arrayContaining(["npc:shiro", "シロ", "しろ", "/a.png [1, 2]"]));
        expect(valueOf(zombieRows({ id: "zombie:chest004", hp: 30, sheetUrl: "/z.png" }, { x: 0, z: 0 }, WORLD), "30")).toBe("HP");
        expect(valueOf(otherAvatarRows("npc001", { x: 0, z: 0 }, WORLD), "npc001")).toBe("ID");
        const chest = { id: "chest004", x: 2, z: 3, waitMs: 0, zombie: false, state: "ready" as const };
        const chestRows = treasureRows(chest, WORLD, "/models/chest.glb");
        expect(values(chestRows)).toEqual(expect.arrayContaining(["chest004", "ready"]));
        expect(valueOf(chestRows, "/models/chest.glb")).toBe("GLB");
        expect(treasureRows({ ...chest, zombie: true }, WORLD, "/models/chest.glb")[0]).not.toEqual(chestRows[0]);
    });

    it("景色の物は、番号と向き (度) を出し、ない項目は省く", () => {
        const tree: SceneryItem = { kind: "tree", x: 1, z: 2, rot: Math.PI / 2, scale: 1.5, color: "#00ff00" };
        const rows = sceneryRows(tree, 3, 10, WORLD, "/models/a.glb");
        expect(values(rows)).toEqual(expect.arrayContaining(["tree", "3 / 10", "90°", "1.50", "#00ff00"]));
        const sign = sceneryRows({ ...tree, kind: "sign", model: "m1", name: "n1", text: "一\n二" }, -1, 10, WORLD, "/models/a.glb");
        expect(sign).toHaveLength(rows.length + 2);
        expect(values(sign)).toContain("一 / 二");
    });

    it("景色の物は、モデルの名前と GLB ファイルをいつも出し、ない物は - にする", () => {
        const lantern: SceneryItem = { kind: "lantern", x: 1, z: 2, rot: 0, scale: 0.7, color: "#ffffff" };
        const single = new Map(sceneryRows(lantern, 3, 10, WORLD, "/models/nature/lantern.glb"));
        expect([single.get("モデル"), single.get("GLB")]).toEqual(["-", "/models/nature/lantern.glb"]);
        const packed = new Map(sceneryRows({ ...lantern, kind: "item", model: "spellbook" }, 3, 10, WORLD, "/models/items/items.glb"));
        expect([packed.get("モデル"), packed.get("GLB")]).toEqual(["spellbook", "/models/items/items.glb"]);
        const board = new Map(sceneryRows({ ...lantern, kind: "board" }, 3, 10, WORLD, undefined));
        expect([board.get("モデル"), board.get("GLB")]).toEqual(["-", "-"]);
    });
});

describe("placeBeside", () => {
    it("マウスの先に置き、はみ出すなら反対側へ回し、画面の外へは出さない", () => {
        expect(placeBeside(100, 50, 500)).toBe(118);
        expect(placeBeside(480, 50, 500)).toBe(412);
        expect(placeBeside(30, 480, 500)).toBe(0);
    });
});

describe("指の長押しのときの置き場所", () => {
    it("横は指を中心にし、画面の外へは出さない", () => {
        expect(placeCentered(200, 100, 400)).toBe(150);
        expect(placeCentered(20, 100, 400)).toBe(0);
        expect(placeCentered(390, 100, 400)).toBe(300);
    });

    it("指で隠れないよう、指の上に置く", () => {
        expect(placeAbove(300, 80, 600, null)).toBe(172);
    });

    it("名前の札が出ていれば、札に重ねず、その上に置く", () => {
        expect(placeAbove(300, 80, 600, 200)).toBe(112);
        expect(placeAbove(300, 80, 600, 290)).toBe(172); // 札が指のすぐ上なら、指からの間を保つ
    });

    it("上に入り切らなければ、札にも指にも重ねず、指の下に置く", () => {
        expect(placeAbove(100, 80, 600, null)).toBe(148);
        expect(placeAbove(300, 230, 600, 200)).toBe(348);
        expect(placeAbove(500, 230, 600, 200)).toBe(370); // 下にも入り切らなければ、画面の下の端に寄せる
    });
});
