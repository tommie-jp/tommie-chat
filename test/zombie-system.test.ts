import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ZombieSystem, parseZombies, type ZombieState } from "../src/ZombieSystem";
import { MAGIC_FLIGHT_MS } from "../src/MagicBolt";

const zombie: ZombieState = { id: "zombie:chest004", x: 7, z: -37, hp: 30 };

function setup() {
    const made = new Set<string>();
    const avatars = {
        createAvatar: vi.fn(async (id: string) => { made.add(id); }),
        dispose: vi.fn((id: string) => { made.delete(id); }),
        has: vi.fn((id: string) => made.has(id)),
        isCreating: vi.fn(() => false),
        setEnabled: vi.fn(),
        syncPosition: vi.fn(),
        updateAnimation: vi.fn(),
        getNameUpdate: vi.fn(() => vi.fn()),
        flash: vi.fn(),
    };
    const bars = { set: vi.fn(), delete: vi.fn() };
    const world = { id: 0 };
    const onFirstNear = vi.fn();
    const sys = new ZombieSystem(avatars, bars, () => world.id, () => "ゾンビ", onFirstNear);
    const frame = (sec = 0.1, x = 100, z = 100) => sys.update(sec, 0, x, z);
    const send = (change: Partial<ZombieState> = {}) => sys.onStates(0, [{ ...zombie, ...change }]);
    return { sys, avatars, bars, world, onFirstNear, frame, send };
}

describe("ZombieSystem", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test("届いたゾンビを 1 度だけ作り、残りの体力を棒に渡す", () => {
        const { avatars, bars, frame, send } = setup();
        send();
        frame();
        frame();
        frame();
        expect(avatars.createAvatar).toHaveBeenCalledTimes(1);
        expect(bars.set.mock.calls).toEqual([[zombie.id, { hp: 1, mp: null }]]);
    });

    test("前の部屋の知らせは使わない", () => {
        const { sys, avatars, world, frame, send } = setup();
        send();
        frame();
        sys.clear();
        world.id = 1;
        send();
        frame();
        expect(avatars.dispose).toHaveBeenCalledWith(zombie.id);
        expect(avatars.createAvatar).toHaveBeenCalledTimes(1);
    });

    test("届いた位置へなめらかに歩く", () => {
        const { sys, frame, send } = setup();
        send();
        frame();
        send({ x: 8 });
        frame(0.1);
        const x = sys.positionOf(zombie.id)!.x;
        expect(x).toBeGreaterThan(7);
        expect(x).toBeLessThan(8);
        frame(1);
        expect(sys.positionOf(zombie.id)!.x).toBe(8);
    });

    test("魔法が当たるのは、弾が届いてから", () => {
        const { avatars, bars, frame, send } = setup();
        send();
        frame();
        frame();
        send({ hp: 20 });
        frame();
        expect(avatars.flash).not.toHaveBeenCalled();
        expect(bars.set).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(MAGIC_FLIGHT_MS);
        frame();
        expect(avatars.flash).toHaveBeenCalledTimes(1);
        expect(bars.set).toHaveBeenLastCalledWith(zombie.id, { hp: 20 / 30, mp: null });
    });

    test("倒れると消えて選べなくなり、復活すると元の場所にまた出る", () => {
        const { sys, avatars, bars, frame, send } = setup();
        send();
        frame();
        frame();
        send({ hp: 0 });
        expect(sys.tap(() => 0)).toBeNull();
        vi.advanceTimersByTime(MAGIC_FLIGHT_MS);
        frame();
        expect(avatars.setEnabled).toHaveBeenLastCalledWith(zombie.id, false);
        expect(bars.delete).toHaveBeenCalledWith(zombie.id);
        send({ x: 9 });
        frame();
        expect(avatars.setEnabled).toHaveBeenLastCalledWith(zombie.id, true);
        expect(sys.positionOf(zombie.id)!.x).toBe(9);
        expect(sys.tap(() => 0)).toBe(zombie.id);
    });

    test("タップにいちばん近いゾンビを選ぶ", () => {
        const { sys } = setup();
        sys.onStates(0, [zombie, { ...zombie, id: "zombie:chest005", x: 17 }]);
        expect(sys.tap((x) => (x === 17 ? 5 : 20))).toBe("zombie:chest005");
        expect(sys.tap(() => null)).toBeNull();
    });

    test("倒し方は、初めて近づいたときだけ知らせる", () => {
        const { onFirstNear, frame, send } = setup();
        send();
        frame();
        frame();
        expect(onFirstNear).not.toHaveBeenCalled();
        frame(0.1, 7, -30);
        frame(0.1, 7, -30);
        expect(onFirstNear).toHaveBeenCalledTimes(1);
    });
});

test("形の違うゾンビは除く", () => {
    expect(parseZombies([zombie, null, { id: 1 }, { ...zombie, hp: "3" }])).toEqual([zombie]);
    expect(parseZombies({})).toEqual([]);
});
