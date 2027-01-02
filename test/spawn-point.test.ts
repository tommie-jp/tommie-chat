import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { SPAWN_POINTS, SPAWN_RADIUS, spawnPointOf } from "../src/SpawnPoint";

const numberIn = (path: string, pattern: RegExp): number => {
    const found = pattern.exec(readFileSync(path, "utf8"));
    if (!found) throw new Error(`${path} に ${pattern} がない`);
    return Number(found[1]);
};

/** Nakama のユーザー ID と同じ形の、毎回同じ並びの ID */
const userIds = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `${(i * 2654435761 % 2 ** 32).toString(16).padStart(8, "0")}-0000-4000-8000-${i.toString(16).padStart(12, "0")}`);

describe("初めに立つ場所", () => {
    test("同じ人は、いつも同じ場所に立つ", () => {
        const [id] = userIds(1);
        expect(spawnPointOf(id)).toEqual(spawnPointOf(id));
    });

    test("町の広場の、物を置かない範囲に収まる", () => {
        const clear = numberIn("nakama/go_src/rpg_map_places.go", /rpgTownClear = ([\d.]+)/);
        expect(SPAWN_RADIUS).toBeLessThanOrEqual(clear);
        for (const { x, z } of SPAWN_POINTS) expect(Math.hypot(x, z)).toBeLessThanOrEqual(SPAWN_RADIUS);
    });

    test("どの 2 か所も 1.2 マス以上離れていて、60 人分以上ある", () => {
        expect(SPAWN_POINTS.length).toBeGreaterThanOrEqual(60);
        SPAWN_POINTS.forEach((a, i) => {
            for (const b of SPAWN_POINTS.slice(0, i)) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(1.2);
        });
    });

    test("立っているだけでは、シロが近づかず、発言も届かない", () => {
        const defs = "nakama/go_src/npc_defs.go", move = "nakama/go_src/npc_move.go";
        const shiro = { x: numberIn(defs, /"npc:shiro".* X: (-?[\d.]+)/), z: numberIn(defs, /"npc:shiro".* Z: (-?[\d.]+)/) };
        const greet = numberIn(move, /npcGreetRange\s*= ([\d.]+)/);
        const heard = numberIn(defs, /"npc:shiro".* Radius: ([\d.]+)/) + numberIn(move, /npcStrollRange\s*= ([\d.]+)/);
        for (const { x, z } of SPAWN_POINTS) expect(Math.hypot(x - shiro.x, z - shiro.z)).toBeGreaterThan(Math.max(greet, heard));
    });

    test("大勢のユーザー ID が、すべての場所へ偏らずに散る", () => {
        const perPoint = 100;
        const counts = new Map(SPAWN_POINTS.map((point) => [point, 0]));
        for (const id of userIds(SPAWN_POINTS.length * perPoint)) counts.set(spawnPointOf(id), counts.get(spawnPointOf(id))! + 1);
        expect(Math.min(...counts.values())).toBeGreaterThan(perPoint * 0.5);
        expect(Math.max(...counts.values())).toBeLessThan(perPoint * 1.5);
    });
});
