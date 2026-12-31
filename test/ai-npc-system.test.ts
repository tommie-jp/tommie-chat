import { describe, expect, test, vi } from "vitest";
import { AiNpcSystem, parseNpcList, type AiNpc } from "../src/AiNpcSystem";

const kita: AiNpc = { id: "npc:kita", name: "キタちゃん", x: 8, z: 8, radius: 5, textureUrl: "/avatars/a.png", charCol: 0, charRow: 0 };

function setup(npcs: AiNpc[] | (() => Promise<AiNpc[]>)) {
    const avatars = {
        createAvatar: vi.fn(async () => ({})),
        dispose: vi.fn(),
        has: vi.fn(() => true),
        updateAnimation: vi.fn(),
        syncPosition: vi.fn((_id: string, _x: number, _z: number) => {}),
        getSpeechUpdate: vi.fn(() => (_: string) => {}),
    };
    const speeches = new Map<string, (text: string) => void>();
    const onNear = vi.fn();
    const reportNotice = vi.fn(async () => true);
    const fetchNpcs = typeof npcs === "function" ? npcs : async () => npcs;
    return { sys: new AiNpcSystem(avatars, speeches, fetchNpcs, onNear, reportNotice), avatars, speeches, onNear, reportNotice };
}

describe("AiNpcSystem", () => {
    test("部屋の NPC を表示し、吹き出しを登録する", async () => {
        const { sys, avatars, speeches } = setup([kita]);
        await sys.load(0);
        expect(avatars.createAvatar).toHaveBeenCalledWith("npc:kita", "/avatars/a.png", 0, 0, 8, 8, "キタちゃん [AI]");
        expect(speeches.has("npc:kita")).toBe(true);
    });

    test("NPC のいない部屋へ移ると消える", async () => {
        const lists = [[kita], []];
        const { sys, avatars, speeches } = setup(async () => lists.shift() ?? []);
        await sys.load(0);
        await sys.load(1);
        expect(avatars.dispose).toHaveBeenCalledWith("npc:kita");
        expect(speeches.size).toBe(0);
    });

    test("取得中に部屋を移ったら、前の部屋の NPC は出さない", async () => {
        const resolvers: ((v: AiNpc[]) => void)[] = [];
        const { sys, avatars } = setup(() => new Promise<AiNpc[]>(r => resolvers.push(r)));
        const first = sys.load(0);
        const second = sys.load(1);
        resolvers[1]([]);
        resolvers[0]([kita]);
        await Promise.all([first, second]);
        expect(avatars.createAvatar).not.toHaveBeenCalled();
    });

    test("作成中に部屋を往復しても、前の作成を待ってから作り直す", async () => {
        const { sys, avatars } = setup([kita]);
        const finish: (() => void)[] = [];
        avatars.createAvatar.mockImplementation(() => new Promise(r => finish.push(() => r({}))));
        const first = sys.load(0);
        await vi.waitFor(() => expect(finish.length).toBe(1));
        const second = sys.load(0);
        await new Promise(r => setTimeout(r, 10));
        expect(avatars.createAvatar).toHaveBeenCalledTimes(1);
        finish[0]();
        await vi.waitFor(() => expect(finish.length).toBe(2));
        finish[1]();
        await Promise.all([first, second]);
        expect(avatars.createAvatar).toHaveBeenCalledTimes(2);
    });

    test("近づいたときに 1 度だけ知らせる", async () => {
        const { sys, onNear } = setup([kita]);
        await sys.load(0);
        sys.update(0.016, 0, 0, 0);
        expect(onNear).not.toHaveBeenCalled();
        sys.update(0.016, 0, 8, 4);
        sys.update(0.016, 0, 0, 0);
        sys.update(0.016, 0, 8, 4);
        expect(onNear).toHaveBeenCalledTimes(1);
        expect(onNear).toHaveBeenCalledWith(kita);
    });

    test("案内は 1 度だけ出し、サーバーへは接続のたびに伝える", async () => {
        const { sys, onNear, reportNotice } = setup([kita]);
        await sys.load(0);
        expect(reportNotice).not.toHaveBeenCalled();
        sys.update(0.016, 0, 8, 4);
        sys.update(0.016, 0, 8, 4);
        expect(reportNotice).toHaveBeenCalledTimes(1);
        await sys.load(0); // 再接続
        sys.update(0.016, 0, 8, 4);
        expect(reportNotice).toHaveBeenCalledTimes(2);
        expect(onNear).toHaveBeenCalledTimes(1);
    });

    test("ログアウトした後は、次の人にも案内を出す", async () => {
        const { sys, onNear } = setup([kita]);
        await sys.load(0);
        sys.update(0.016, 0, 8, 4);
        sys.reset();
        await sys.load(0);
        sys.update(0.016, 0, 8, 4);
        expect(onNear).toHaveBeenCalledTimes(2);
    });

    test("案内を伝えられなかったら、少し後にもう一度伝える", async () => {
        vi.useFakeTimers();
        try {
            const { sys, reportNotice } = setup([kita]);
            reportNotice.mockResolvedValueOnce(false);
            await sys.load(0);
            sys.update(0.016, 0, 8, 4);
            await vi.advanceTimersByTimeAsync(500);
            sys.update(0.016, 0, 8, 4);
            expect(reportNotice).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(600);
            sys.update(0.016, 0, 8, 4);
            sys.update(0.016, 0, 8, 4);
            expect(reportNotice).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    test("届いた位置まで歩き、行き過ぎない", async () => {
        const { sys, avatars } = setup([kita]);
        await sys.load(0);
        sys.moveTo("npc:kita", 8.5, 8);
        sys.update(0.1, 0, 100, 100);
        const [, x] = avatars.syncPosition.mock.lastCall!;
        expect(x).toBeGreaterThan(8);
        expect(x).toBeLessThan(8.5);
        for (let i = 0; i < 10; i++) sys.update(0.1, 0, 100, 100);
        expect(avatars.syncPosition.mock.lastCall).toEqual(["npc:kita", 8.5, 8]);
    });

    test("遠い位置が届いたら、歩かせずに移す", async () => {
        const { sys, avatars } = setup([kita]);
        await sys.load(0);
        sys.moveTo("npc:kita", 20, 8);
        expect(avatars.syncPosition).toHaveBeenCalledWith("npc:kita", 20, 8);
    });

    test("歩いてきた NPC が届く距離に入ったら知らせる", async () => {
        const { sys, onNear } = setup([kita]);
        await sys.load(0);
        sys.update(0.1, 0, 8, 0);
        expect(onNear).not.toHaveBeenCalled();
        sys.moveTo("npc:kita", 8, 4);
        for (let i = 0; i < 10; i++) sys.update(0.1, 0, 8, 0);
        expect(onNear).toHaveBeenCalledTimes(1);
    });

    test("読み込み中に届いた位置を、取得した位置より優先する", async () => {
        let resolve: (v: AiNpc[]) => void = () => {};
        const { sys, avatars } = setup(() => new Promise<AiNpc[]>(r => { resolve = r; }));
        const loading = sys.load(0);
        sys.moveTo("npc:kita", 10, 9);
        resolve([kita]);
        await loading;
        expect(avatars.createAvatar).toHaveBeenCalledWith("npc:kita", "/avatars/a.png", 0, 0, 10, 9, "キタちゃん [AI]");
    });
});

describe("parseNpcList", () => {
    test("形の崩れた項目と不正な画像 URL を除く", () => {
        const got = parseNpcList({ npcs: [kita, { id: "x" }, null, { ...kita, id: "npc:b", textureUrl: "https://evil.example/a.png" }] });
        expect(got.map(n => n.id)).toEqual(["npc:kita", "npc:b"]);
        expect(got[1].textureUrl.startsWith("/avatars/")).toBe(true);
    });

    test("一覧がなければ空", () => {
        expect(parseNpcList(null)).toEqual([]);
        expect(parseNpcList({})).toEqual([]);
    });
});
