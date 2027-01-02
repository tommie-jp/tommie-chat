import { describe, expect, test, vi } from "vitest";
import { GROUND_PLAN_WAIT_MS, type GroundPlan, type GroundPlanReply } from "../src/GroundPlan";
import { GroundPlanner } from "../src/GroundPlanner";

const CELLS = [[0, 0, 1], [0, -1, 1]] as const;

function plan(id: number, extra: Partial<GroundPlan> = {}): GroundPlan {
    return { id, cells: CELLS, message: "道を 2 枚敷きます。", error: null, clipped: false, ...extra };
}

/** 応答を手で返せる、偽のサーバー */
function setup() {
    const replies: ((reply: GroundPlanReply) => void)[] = [];
    const rejects: ((e: unknown) => void)[] = [];
    const request = vi.fn((_text: string) => new Promise<GroundPlanReply>((resolve, reject) => {
        replies.push(resolve);
        rejects.push(reject);
    }));
    const lay = vi.fn();
    const preview = { show: vi.fn(), hide: vi.fn() };
    const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
    const timer = {
        set: (fn: () => void, ms: number) => timers[timers.push({ fn, ms, cleared: false }) - 1],
        clear: (handle: unknown) => { (handle as { cleared: boolean }).cleared = true; },
    };
    const where = { room: 5 };
    const planner = new GroundPlanner(request, lay, preview, timer, () => where.room);
    const changed = vi.fn();
    planner.listen(changed);
    /** n 回目の頼みに、応答を返す */
    const reply = async (n: number, value: GroundPlanReply) => {
        replies[n](value);
        await Promise.resolve();
        await Promise.resolve();
    };
    return { planner, request, lay, preview, timers, changed, reply, rejects, where };
}

describe("GroundPlanner", () => {
    test("頼むと待ち始め、届いた案を下見で見せ、「敷く」で地面に敷く", async () => {
        const { planner, request, lay, preview, reply, changed } = setup();
        expect(planner.ask("  前へ道を 2 枚 ")).toBe(true);
        expect(request).toHaveBeenCalledWith("前へ道を 2 枚");
        expect(planner.phase).toBe("waiting");

        await reply(0, { ok: true, id: 7, left: 29 });
        expect(planner.left).toBe(29);
        planner.receive(plan(7));
        expect(planner.phase).toBe("preview");
        expect(preview.show).toHaveBeenCalledWith(CELLS);
        expect(planner.message).toBe("道を 2 枚敷きます。");
        expect(planner.cellCount).toBe(2);
        expect(lay).not.toHaveBeenCalled(); // 押すまでは敷かない

        planner.confirm();
        expect(lay).toHaveBeenCalledWith(CELLS);
        expect(planner.phase).toBe("idle");
        expect(planner.message).toBe("");
        expect(preview.hide).toHaveBeenCalled();
        expect(changed).toHaveBeenCalled();
        planner.confirm(); // 2 回押しても、1 回しか敷かない
        expect(lay).toHaveBeenCalledTimes(1);
    });

    test("頼んだ番号と違う案は使わない (同じ人の別のタブが頼んだ案)", async () => {
        const { planner, preview, reply } = setup();
        planner.ask("道");
        await reply(0, { ok: true, id: 7, left: 3 });
        planner.receive(plan(8));
        expect(planner.phase).toBe("waiting");
        expect(preview.show).not.toHaveBeenCalled();
        planner.receive(plan(7));
        expect(planner.phase).toBe("preview");
    });

    test("応答より先に届いた案も、番号が分かったら使う", async () => {
        const { planner, reply } = setup();
        planner.ask("道");
        planner.receive(plan(6)); // ほかのタブの案
        planner.receive(plan(7));
        expect(planner.phase).toBe("waiting");
        await reply(0, { ok: true, id: 7, left: 3 });
        expect(planner.phase).toBe("preview");
    });

    test("頼んでいないときに届いた案は使わない", () => {
        const { planner, preview } = setup();
        planner.receive(plan(1));
        expect(planner.phase).toBe("idle");
        expect(preview.show).not.toHaveBeenCalled();
    });

    test("空の文と、待っている間の 2 回目は送らない。長すぎる文は、送らずに知らせる", () => {
        const { planner, request } = setup();
        expect(planner.ask("   ")).toBe(false);
        expect(planner.ask("あ".repeat(201))).toBe(false);
        expect(planner.note).toBe("ground.plan_too_long");
        expect(request).not.toHaveBeenCalled();
        expect(planner.ask("あ".repeat(200))).toBe(true);
        expect(planner.note).toBeNull(); // 頼み直したら、前の知らせは消す
        expect(planner.ask("川")).toBe(false);
        expect(request).toHaveBeenCalledTimes(1);
    });

    test("サーバーが断ったら、理由を知らせて、また頼める", async () => {
        const { planner, reply, timers } = setup();
        planner.ask("道");
        await reply(0, { ok: false, reason: "daily" });
        expect(planner.phase).toBe("idle");
        expect(planner.note).toBe("ground.plan_daily");
        expect(timers[0].cleared).toBe(true);
        expect(planner.ask("道")).toBe(true);
    });

    test("通信が失敗しても、待ち続けない", async () => {
        const { planner, rejects } = setup();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        planner.ask("道");
        rejects[0](new Error("socket closed"));
        await Promise.resolve();
        await Promise.resolve();
        expect(planner.phase).toBe("idle");
        expect(planner.note).toBe("ground.plan_failed");
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    test("案を作れなかった理由を知らせる", async () => {
        for (const [error, note] of [["failed", "ground.plan_failed"], ["refused", "ground.plan_refused"], ["toolarge", "ground.plan_toolarge"], ["invalid", "ground.plan_invalid"]] as const) {
            const { planner, preview, reply } = setup();
            planner.ask("道");
            await reply(0, { ok: true, id: 1, left: 0 });
            planner.receive(plan(1, { cells: [], message: "", error }));
            expect(planner.phase).toBe("idle");
            expect(planner.note).toBe(note);
            expect(preview.show).not.toHaveBeenCalled();
        }
    });

    test("タイルのない案は、下見にせず、AI の一言だけを見せる", async () => {
        const { planner, preview, lay, reply } = setup();
        planner.ask("こんにちは");
        await reply(0, { ok: true, id: 1, left: 5 });
        planner.receive(plan(1, { cells: [], message: "道と川を敷けます。" }));
        expect(planner.phase).toBe("idle");
        expect(planner.message).toBe("道と川を敷けます。");
        expect(preview.show).not.toHaveBeenCalled();
        planner.confirm();
        expect(lay).not.toHaveBeenCalled();
    });

    test("タイルも一言もない案は、変わる所がないと知らせる。部屋の外を省いた案は、そう知らせる", async () => {
        const nothing = setup();
        nothing.planner.ask("道");
        await nothing.reply(0, { ok: true, id: 1, left: 5 });
        nothing.planner.receive(plan(1, { cells: [], message: "" }));
        expect(nothing.planner.note).toBe("ground.plan_nothing");

        const clipped = setup();
        clipped.planner.ask("道");
        await clipped.reply(0, { ok: true, id: 1, left: 5 });
        clipped.planner.receive(plan(1, { clipped: true }));
        expect(clipped.planner.phase).toBe("preview");
        expect(clipped.planner.note).toBe("ground.plan_clipped");
    });

    test("やめて頼み直した後に、前の頼みの応答と案が届いても、新しい頼みを待ち続ける", async () => {
        for (const stale of [{ ok: true, id: 1, left: 5 }, { ok: false, reason: "busy" }] as const) {
            const { planner, preview, reply } = setup();
            planner.ask("道");
            planner.discard();
            planner.ask("川");
            await reply(0, stale); // 1 回目の応答が、後から届いた
            planner.receive(plan(1)); // 1 回目の案
            expect(planner.phase).toBe("waiting");
            expect(planner.note).toBeNull();
            expect(preview.show).not.toHaveBeenCalled();
            await reply(1, { ok: true, id: 2, left: 4 });
            planner.receive(plan(2));
            expect(planner.phase).toBe("preview");
        }
    });

    test("時間切れの後に応答が届いても、案を待ち直さない", async () => {
        const { planner, timers, preview, reply } = setup();
        planner.ask("道");
        timers[0].fn();
        await reply(0, { ok: true, id: 1, left: 5 });
        planner.receive(plan(1));
        expect(planner.phase).toBe("idle");
        expect(planner.note).toBe("ground.plan_timeout");
        expect(preview.show).not.toHaveBeenCalled();
    });

    test("下見を出したまま部屋を移ったら、「敷く」を押しても、別の部屋には敷かない", async () => {
        const { planner, lay, preview, reply, where } = setup();
        planner.ask("道");
        await reply(0, { ok: true, id: 1, left: 5 });
        planner.receive(plan(1));
        where.room = 6; // 部屋を移る途中 (下見を消す知らせは、まだ来ていない)
        planner.confirm();
        expect(lay).not.toHaveBeenCalled();
        expect(planner.phase).toBe("idle");
        expect(preview.hide).toHaveBeenCalled();
    });

    test("案を待つ間に部屋を移ったら、届いた案は見せない", async () => {
        const { planner, preview, reply, where } = setup();
        planner.ask("道");
        await reply(0, { ok: true, id: 1, left: 5 });
        where.room = 6;
        planner.receive(plan(1));
        expect(planner.phase).toBe("idle");
        expect(preview.show).not.toHaveBeenCalled();
    });

    test("20 秒待っても案が来なければ、時間切れを知らせ、後から届いた案は使わない", async () => {
        const { planner, timers, preview, reply } = setup();
        planner.ask("道");
        await reply(0, { ok: true, id: 1, left: 5 });
        expect(timers[0].ms).toBe(GROUND_PLAN_WAIT_MS);
        timers[0].fn();
        expect(planner.phase).toBe("idle");
        expect(planner.note).toBe("ground.plan_timeout");
        planner.receive(plan(1));
        expect(preview.show).not.toHaveBeenCalled();
    });

    test("やめると、下見が消え、待っていた応答と案は使わない", async () => {
        const { planner, preview, lay, reply, timers } = setup();
        planner.ask("道");
        expect(planner.discard()).toBe(true);
        expect(planner.phase).toBe("idle");
        expect(timers[0].cleared).toBe(true);
        await reply(0, { ok: true, id: 1, left: 5 }); // やめた後に届いた応答
        planner.receive(plan(1));
        expect(planner.phase).toBe("idle");
        expect(preview.show).not.toHaveBeenCalled();
        timers[0].fn(); // 止めたはずの時計が動いても、時間切れにしない
        expect(planner.note).toBeNull();

        planner.ask("道");
        await reply(1, { ok: true, id: 2, left: 4 });
        planner.receive(plan(2));
        expect(planner.discard()).toBe(true);
        expect(planner.phase).toBe("idle");
        expect(lay).not.toHaveBeenCalled();
        expect(planner.discard()).toBe(false); // やめる物がない
    });

    test("下見を出したまま頼み直すと、前の下見を消して待ち始める", async () => {
        const { planner, preview, reply } = setup();
        planner.ask("道");
        await reply(0, { ok: true, id: 1, left: 5 });
        planner.receive(plan(1));
        preview.hide.mockClear();
        expect(planner.ask("川")).toBe(true);
        expect(preview.hide).toHaveBeenCalled();
        expect(planner.phase).toBe("waiting");
        expect(planner.message).toBe("");
        planner.receive(plan(1)); // 前の案がもう一度届いても使わない
        expect(planner.phase).toBe("waiting");
    });
});
