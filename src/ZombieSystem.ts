import { headTo, standAt, stepWalk, type Walk } from "./ServerWalk";
import { MAGIC_FLIGHT_MS } from "./MagicBolt";
import type { BarLevels } from "./VitalsBarLevels";

/** サーバーから届くゾンビの状態 (nakama/go_src/zombie.go)。hp が 0 なら倒れている */
export interface ZombieState {
    id: string;
    x: number;
    z: number;
    hp: number;
}

/** 開発者モードで出す情報 */
export interface ZombieInfo {
    id: string;
    hp: number;
    sheetUrl: string;
}

const SHEETS = ["026-zombie-SWEN", "026-rotting_zombie-SWEN", "026-headless_zombie-SWEN"].map((name) => `/avatars/${name}.png`);
/** HP の最大値 (nakama/go_src/zombie.go の zombieHP) */
const MAX_HP = 30;
/** この距離 (マス) まで近づいたら、倒し方を 1 度だけ知らせる */
const HINT_DISTANCE = 9;

/** SpriteAvatarSystem のうち、ここで使う部分 */
interface AvatarRenderer {
    createAvatar(id: string, sheetUrl: string, charCol: number, charRow: number, x: number, z: number, name: string): Promise<unknown>;
    dispose(id: string): void;
    has(id: string): boolean;
    isCreating(id: string): boolean;
    setEnabled(id: string, enabled: boolean): void;
    syncPosition(id: string, x: number, z: number): void;
    updateAnimation(id: string, camAlpha: number): void;
    getNameUpdate(id: string): ((name: string, color?: string, suffix?: string) => void) | undefined;
    flash(id: string): void;
}

/** VitalsBars のうち、ここで使う部分 */
interface Bars {
    set(id: string, levels: BarLevels): void;
    delete(id: string): void;
}

interface Zombie {
    walk: Walk;
    hp: number;
    /** 画面に映した HP。魔法の弾が当たるまで hp より遅れる。まだ映していなければ null */
    shownHp: number | null;
    hitTimer?: ReturnType<typeof setTimeout>;
}

/** 届いた一覧から、使える項目だけを取り出す */
export function parseZombies(list: unknown): ZombieState[] {
    if (!Array.isArray(list)) return [];
    return list.filter((v: Partial<ZombieState> | null): v is ZombieState =>
        !!v && typeof v.id === "string" && [v.x, v.z, v.hp].every((n) => Number.isFinite(n)));
}

const sheetOf = (id: string): string => SHEETS[id.charCodeAt(id.length - 1) % SHEETS.length];

/** ゾンビの表示。位置も HP もサーバーが決める */
export class ZombieSystem {
    private readonly zombies = new Map<string, Zombie>();
    private isHinted = false;

    constructor(
        private readonly avatars: AvatarRenderer,
        private readonly bars: Bars,
        private readonly currentWorldId: () => number,
        private readonly getName: () => string,
        /** 初めて近づいた */
        private readonly onFirstNear: () => void,
    ) {}

    /** 状態が届いた。部屋を移った直後に届いた、前の部屋の分は使わない */
    onStates(worldId: number, states: ZombieState[]): void {
        if (worldId !== this.currentWorldId()) return;
        for (const s of states) this.apply(s);
    }

    private apply({ id, x, z, hp }: ZombieState): void {
        const known = this.zombies.get(id);
        if (!known) {
            this.zombies.set(id, { walk: standAt(x, z), hp, shownHp: null });
            return;
        }
        const isHit = hp < known.hp;
        const isBack = known.hp <= 0 && hp > 0; // 元の場所に戻った
        known.walk = isBack ? standAt(x, z) : headTo(known.walk, x, z);
        known.hp = hp;
        if (isBack) known.shownHp = null;
        if (!isHit) return;
        clearTimeout(known.hitTimer);
        known.hitTimer = setTimeout(() => {
            this.avatars.flash(id);
            known.shownHp = null; // 次のフレームで映し直す
        }, MAGIC_FLIGHT_MS);
    }

    clear(): void {
        for (const [id, zombie] of this.zombies) {
            clearTimeout(zombie.hitTimer);
            this.avatars.dispose(id);
            this.bars.delete(id);
        }
        this.zombies.clear();
    }

    /** 今の位置。いないか、倒れていれば null */
    positionOf(id: string): { x: number; z: number } | null {
        const zombie = this.zombies.get(id);
        return zombie ? { x: zombie.walk.x, z: zombie.walk.z } : null;
    }

    infoOf(id: string): ZombieInfo | null {
        const zombie = this.zombies.get(id);
        return zombie ? { id, hp: zombie.hp, sheetUrl: sheetOf(id) } : null;
    }

    /** タップに当たった、いちばん近いゾンビ。missOf は中心からのずれ (外れていれば null) */
    tap(missOf: (x: number, z: number) => number | null): string | null {
        let hit: string | null = null;
        let least = Infinity;
        for (const [id, { walk, hp }] of this.zombies) {
            const miss = hp > 0 ? missOf(walk.x, walk.z) : null;
            if (miss === null || miss >= least) continue;
            hit = id;
            least = miss;
        }
        return hit;
    }

    /** 毎フレーム呼ぶ */
    update(deltaTime: number, camAlpha: number, playerX: number, playerZ: number): void {
        for (const [id, zombie] of this.zombies) {
            const walk = zombie.walk = stepWalk(zombie.walk, deltaTime);
            if (!this.avatars.has(id)) {
                this.create(id, walk);
                continue;
            }
            if (zombie.shownHp === null) this.showHp(id, zombie);
            this.avatars.syncPosition(id, walk.x, walk.z);
            this.avatars.updateAnimation(id, camAlpha);
            if (!this.isHinted && zombie.hp > 0 && Math.hypot(playerX - walk.x, playerZ - walk.z) <= HINT_DISTANCE) {
                this.isHinted = true;
                this.onFirstNear();
            }
        }
    }

    private create(id: string, { x, z }: Walk): void {
        if (this.avatars.isCreating(id)) return;
        this.avatars.createAvatar(id, sheetOf(id), 0, 0, x, z, this.getName()).catch((e) => console.warn("ZombieSystem.create:", e));
    }

    private showHp(id: string, zombie: Zombie): void {
        zombie.shownHp = zombie.hp;
        this.avatars.setEnabled(id, zombie.hp > 0);
        this.avatars.getNameUpdate(id)?.(this.getName()); // 言語を変えていれば、ここで直る
        if (zombie.hp > 0) this.bars.set(id, { hp: zombie.hp / MAX_HP, mp: null });
        else this.bars.delete(id); // 戻ってきたときに、満タンから始める
    }
}
