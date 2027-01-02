import {
    Engine,
    Scene,
    Vector3,
    Color4,
    MeshBuilder,
    HemisphericLight,
    DirectionalLight,
    ArcRotateCamera,
    StandardMaterial,
    Color3,
    Mesh,
    Material,
    PointerEventTypes,
    DefaultRenderingPipeline,
    Matrix,
    type Ray,
    type TransformNode
} from "@babylonjs/core";
import { GridMaterial } from "@babylonjs/materials";
import { AdvancedDynamicTexture, TextBlock, Rectangle } from "@babylonjs/gui";
import "@babylonjs/loaders";
import { NakamaService } from "./NakamaService";
import { loadAllChunks, saveChunks, ChunkRecord } from "./ChunkDB";
import { CHUNK_SIZE, CHUNK_COUNT } from "./WorldConstants";
import { BuildGrid } from "./BuildGrid";
import { CloudSystem } from "./CloudSystem";
import { SceneFog } from "./SceneFog";
import { AvatarSystem } from "./AvatarSystem";
import { SpriteAvatarSystem } from "./SpriteAvatarSystem";
import { NPCSystem } from "./NPCSystem";
import { AiNpcSystem } from "./AiNpcSystem";
import { TreasureSystem } from "./TreasureSystem";
import { MODEL_URL as TREASURE_MODEL_URL, TreasureBox } from "./TreasureBox";
import { CHEST_TARGET, ZOMBIE_TARGET, approach, besideChest, tapMissPx } from "./TapTarget";
import { ZombieSystem } from "./ZombieSystem";
import { shootMagicBolt } from "./MagicBolt";
import { playBattleSound } from "./BattleSound";
import { showVitals, toBarLevels, type Vitals } from "./VitalsDisplay";
import { playTreasureSound } from "./TreasureSound";
import { CampfireSound } from "./CampfireSound";
import { CampfireView } from "./CampfireView";
import { SceneryModel } from "./SceneryModel";
import { AvatarHover } from "./AvatarHover";
import { VitalsBars } from "./VitalsBars";
import { DevHoverInfo } from "./DevHoverInfo";
import { aiNpcRows, otherAvatarRows, sceneryRows, treasureRows, zombieRows, type InfoRow } from "./DevInfo";
import { SELF_AVATAR_ID } from "./AvatarStand";
import { SceneryHover } from "./SceneryHover";
import { distanceToBlock } from "./SightLine";
import { openBoardPanel, waitForOtherModals } from "./BoardPanel";
import { isBoardNew, markBoardSeen } from "./BoardSeen";
import { CAMERA_FOV, INITIAL_CAMERA_BETA, targetLift } from "./CameraFollow";
import { spawnPointOf, type SpawnPoint } from "./SpawnPoint";
import { BoardView, boardTopShape, isReadingSide } from "./BoardView";
import { boardText, nearbyText, sceneryName } from "./SceneryName";
import { SceneryKinds, ScenerySystem, type SceneryItem } from "./ScenerySystem";
import { loadLeafTexture } from "./LeafTexture";
import { isLeafColor, ITEMS_URL, KIT_URL, NatureKitView, TOWN_URL } from "./NatureKitView";
import { SeeThroughView } from "./SeeThroughView";
import { GroundEditor } from "./GroundEditor";
import { planForward, type GroundPlanCell, type GroundPlanReply } from "./GroundPlan";
import { GroundPlanPreview } from "./GroundPlanPreview";
import { GroundPlanner } from "./GroundPlanner";
import { GROUND_KIND, GroundTileSystem, groundEditMessage, type GroundEditReply, type GroundKindName, type TilePosition } from "./GroundTiles";
import { PIPOYA_GROUND_URL } from "./GroundAtlas";
import { GroundTileView, isKitGrass, TILES_URL } from "./GroundTileView";
import { loadAtlasPictures } from "./AtlasPictures";
import { loadKitShapes } from "./KitShapes";
import { MinimapShapes } from "./MinimapShapes";
import { MinimapTerrain } from "./MinimapTerrain";
import { setThinInstanceCount } from "./ThinInstanceCount";
import { SignView } from "./SignView";
import { TorchView } from "./TorchView";
import { TreasureLabel } from "./TreasureLabel";
import { showGold } from "./GoldDisplay";
import { showToast } from "./Toast";
import { AOIManager } from "./AOIManager";
import { setupHtmlUI } from "./UIPanel";
import { setupDebugOverlay } from "./DebugOverlay";
import { prof } from "./Profiler";
import { t } from "./i18n";
import { DEFAULT_AVATAR_URL, formatNumber, isAvatarUrl } from "./utils";
import { RateMeter } from "./RateMeter";

/** カメラの初期の向き (-z 方向を見る) */
const INITIAL_CAMERA_ALPHA = Math.PI / 2;

/** 角度差を [-π, π] に正規化 */
const wrapAngle = (d: number) => d - Math.PI * 2 * Math.round(d / (Math.PI * 2));

/**
 * localStorage からアバター URL を読み込み、旧 /s3/avatars/ 形式は
 * /avatars/ 形式に透過的に移行する（MinIO 障害時の静的フォールバック用）。
 */
function loadAvatarUrlFromStorage(): string {
    const raw = localStorage.getItem("spriteAvatarUrl") ?? "";
    if (raw.startsWith("/s3/avatars/")) {
        const migrated = "/avatars/" + raw.slice("/s3/avatars/".length);
        localStorage.setItem("spriteAvatarUrl", migrated);
        return migrated;
    }
    return isAvatarUrl(raw) ? raw : DEFAULT_AVATAR_URL;
}

/** 魔法の決まり。判定はサーバー (nakama/go_src/zombie.go, vitals.go) が行う */
const MAGIC_REACH = 8;
const MAGIC_COST = 10;
const MAGIC_INTERVAL_MS = 1000;

/** 下の地面の色。タイルの草もこの色で塗り、タイルを読み込む前と後で色が変わらないようにする */
const GROUND_COLOR = "#a2d897";
const GROUND_LINE_COLOR = "#8ec984";
/** 足元に出す印の高さ。地面に敷くタイルの草の面 (0.03) より上、自分の足元の台の上面 (0.06) より下 */
const GROUND_MARK_Y = 0.04;
/** ビルドモードのマス目の高さ。タイルの草の面より上、足元の印より下 */
const BUILD_GRID_Y = 0.035;
/** 地面の編集の枠の高さ。足元の印より上、足元の台の上面 (0.06) より下 */
const GROUND_EDIT_Y = 0.045;
/** AI の案の下見の高さ。編集の枠のすぐ上 */
const GROUND_PLAN_Y = GROUND_EDIT_Y + 0.005;
/** 左下の部屋名・座標と、右下のバージョン表示の間に空ける幅 */
const COORD_DISPLAY_GAP_PX = 12;

/** 木をまとめて描く区画の大きさ (マス)。木は部屋の全面に 50 マスおきに立つ */
const TREE_REGION_SIZE = 100;
/** 木や崖は、アバターの 4 か所 (頭・胸・左右の端) のうち、これだけ隠れたら透かす。細い幹や柵では透かさない */
const MOSTLY_HIDDEN = 3;
/** 看板の文と、見本市の物の名前を出す距離 (マス) */
const SIGN_READ_DISTANCE = 5.5; // 看板は幅 8 マスの道の脇に立つので、道のまん中を歩いても読めるようにする
const SAMPLE_READ_DISTANCE = 2.5;
const TOWN_READ_DISTANCE = 10; // 町の建物は奥行きが 14 マスまであるので、正面に立てば名前が出るようにする
/** 近づくと文を出す距離 (種類ごと)。ないものは SAMPLE_READ_DISTANCE */
const READ_DISTANCES: Readonly<Record<string, number>> = {
    sign: SIGN_READ_DISTANCE, town: TOWN_READ_DISTANCE, board: 0, // 掲示板の文は、いつも板に書いてあるので、札では出さない
};

export class GameScene {
    engine: Engine;
    scene: Scene;
    camera!: ArcRotateCamera;
    playerBox!: Mesh;

    targetPosition: Vector3 | null = null;
    private avatarHover!: AvatarHover;
    private sceneryHover!: SceneryHover;
    /** 飾りの種類 → 読み込む GLB の URL。開発者モードの情報に出す */
    private readonly sceneryUrls = new Map<string, string>();
    /** タップしたプレイヤー (自分も含む) の ID。続く click で、その人の画面を開く */
    private tappedPlayerId: string | null = null;
    /** ほかのプレイヤーがタップされた */
    onPlayerTapped?: (sessionId: string) => void;
    /** 開発者モードで出す、プレイヤーの情報 */
    describePlayer?: (sessionId: string, at: Vector3) => InfoRow[] | null;
    private readonly moveSpeed = 2.0;

    // カメラパンオフセット（右ドラッグで操作、キャラ追従を維持）
    panOffset = new Vector3(0, 0, 0);
    private isPanning = false;
    private panLastX = 0;
    private panLastY = 0;

    private inputMap: { [key: string]: boolean } = {};
    private lastKeyboardSendTime = 0;

    // レンダーループ用再利用 Vector3（毎フレーム new を避ける）
    private readonly _tmpMoveDir = new Vector3();
    private readonly _tmpTarget = new Vector3();
    private readonly _tmpDirection = new Vector3();
    private readonly _tmpPanTest = new Vector3();

    // DOM要素キャッシュ（座標表示・フッター）
    private _elCoordDisplay: HTMLElement | null = null;
    private _elCdWorld: HTMLElement | null = null;
    private _elCdPos: HTMLElement | null = null;
    private _elFooterVersion: HTMLElement | null = null;
    private _elSendBtn: HTMLElement | null = null;

    private hoverMarker!: Mesh;
    private clickMarker!: Mesh;
    previewBlock!: Mesh;
    previewMat!: StandardMaterial;

    updatePlayerSpeech!: (newText: string) => void;
    updatePlayerNameTag!: (newName: string, color?: string, suffix?: string) => void;
    /** 自分の所持数を、画面右上と自分の名札に出す。null なら隠す */
    showOwnGold(gold: number | null): void {
        showGold(gold);
        this.spriteAvatarSystem.setGold("__self__", gold);
    }
    /** 右上ping-displayに表示する自分の名前（アバター名タグと同一文字列） */
    selfNameLabel = "";
    refreshSelfNameTag?: () => void;
    nakama = new NakamaService();
    private renderingPipeline: DefaultRenderingPipeline | null = null;
    private camSpecLight!: DirectionalLight;

    remoteAvatars = new Map<string, Mesh>();
    remoteTargets = new Map<string, { x: number; z: number }>();
    remoteSpeeches = new Map<string, (text: string) => void>();
    remoteNameUpdaters = new Map<string, (newName: string, color?: string, suffix?: string) => void>();

    // ===== 地面 =====
    private ground!: Mesh;
    private gridMaterial!: GridMaterial;
    private isGroundCovered = false;
    // ===== 地面ブロック =====
    chunks = new Map<string, { cells: Uint8Array; hash: bigint }>();
    private dbHashes = new Map<string, string>();
    currentUserId: string | null = null;

    /** クリックで歩くとき、進む向きへカメラを回すか。手前をクリックすると視点が裏返って戸惑うので、初めは回さない */
    camAutoRotate = false;
    // ブロックは Thin Instance 化（不透明・半透明で2つのソースメッシュ、per-instance 行列＋色）
    private blockSrcOpaque?: Mesh;
    private blockSrcAlpha?: Mesh;
    private blockMatOpaque?: StandardMaterial;
    private blockMatAlpha?: StandardMaterial;
    private blockMatrixBufOpaque?: Float32Array;
    private blockColorBufOpaque?: Float32Array;
    private blockMatrixBufAlpha?: Float32Array;
    private blockColorBufAlpha?: Float32Array;
    private blockSlotCountOpaque = 0;
    private blockSlotCountAlpha = 0;
    private blockFreeSlotsOpaque: number[] = [];
    private blockFreeSlotsAlpha: number[] = [];
    private blockSlotByKey = new Map<number, { alpha: boolean; slot: number }>();
    private static readonly BLOCK_BUF_INITIAL = 256;
    private isBuildMode = false;
    private buildGrid: BuildGrid | null = null;
    get buildMode(): boolean { return this.isBuildMode; }
    /** 切り替える所が多いので、マス目はここで一緒に出し入れする */
    set buildMode(isOn: boolean) {
        this.isBuildMode = isOn;
        if (isOn) this.groundEditor?.stop(); // ブロックと地面は、同時に編集しない
        this.buildGrid?.setVisible(isOn || !!this.groundEditor?.isOn);
    }
    latestPingAvg: number | null = null;
    /** 右上バッジの接続状態: "connected" | "retry" | "disconnected" */
    connectionState: "connected" | "retry" | "disconnected" = "disconnected";
    /** ミニマップ回転モード（true=プレイヤー向き追従、false=北固定） */
    minimapRotate = true;
    /** ツールチップ表示（false で全 title 属性を無効化） */
    tooltipsEnabled = !document.cookie.includes("tooltips=0");
    playerTextureUrl = loadAvatarUrlFromStorage();
    playerCharCol = parseInt(localStorage.getItem("spriteAvatarCol") ?? "0", 10) || 0;
    playerCharRow = parseInt(localStorage.getItem("spriteAvatarRow") ?? "0", 10) || 0;
    avatarDepth = 0.05;

    // フレームプロファイル（ms単位、10フレーム移動平均）
    frameProfile = { playerMove: 0, remoteAvatars: 0, npc: 0, total: 0 };
    private _profileAccum = { playerMove: 0, remoteAvatars: 0, npc: 0, total: 0, frames: 0 };
    /** DevTools Performance タブの Timings レーンに mark/measure を出すか */
    profiling = false;
    // プロファイル履歴リングバッファ（最大600フレーム = 約10秒分、O(1) 追加）
    private _profileRing: ({ ts: number; playerMove: number; remoteAvatars: number; npc: number; total: number; avatarCount: number } | null)[] = new Array(600).fill(null);
    private _profileRingIdx = 0;
    private _profileRingLen = 0;

    /** 外部参照用: リングバッファを時系列順の配列として返す */
    get _profileHistory(): { ts: number; playerMove: number; remoteAvatars: number; npc: number; total: number; avatarCount: number }[] {
        const cap = this._profileRing.length;
        const len = this._profileRingLen;
        const start = (this._profileRingIdx - len + cap) % cap;
        const result = new Array(len);
        for (let i = 0; i < len; i++) result[i] = this._profileRing[(start + i) % cap]!;
        return result;
    }
    /** ユーザーリスト DOM 再構築プロファイル（UIPanel から書き込まれる） */
    userListProfile = { userCount: 0 };
    /** プレイヤーリストの描き直しの回数と時間 */
    readonly userListRate = new RateMeter();
    /** 関数呼び出しカウンタ（プロファイル期間中に加算、profileDump で表示） */
    callCounts: Record<string, number> = {};

    // サブシステム
    avatarSystem!: AvatarSystem;
    spriteAvatarSystem!: SpriteAvatarSystem;
    cloudSystem!: CloudSystem;
    /** フォグの入り切り。地面の編集中は、設定を変えずに消す */
    sceneFog!: SceneFog;
    npcSystem!: NPCSystem;
    aiNpcSystem!: AiNpcSystem;
    treasureSystem!: TreasureSystem;
    scenerySystem!: ScenerySystem;
    groundTileSystem!: GroundTileSystem;
    /** ミニマップに描く地形 (地面のタイル・ブロック・飾り)。変わった所を、ここに知らせる */
    minimapTerrain!: MinimapTerrain;
    /** 地面の編集モード (道・川を敷く)。画面の操作は GroundEditUI */
    groundEditor!: GroundEditor;
    /** 今いる部屋の地面を、自分が編集できるかが変わったら呼ばれる */
    onGroundCanEdit?: (canEdit: boolean) => void;
    /** 地面を文章で敷く案の進み具合 (AI に頼む・下見・敷く)。画面の操作は GroundPlanUI */
    groundPlanner!: GroundPlanner;
    /** 今いる部屋で、文章で敷く案を AI に頼めるかが変わったら呼ばれる */
    onGroundCanPlan?: (canPlan: boolean) => void;
    zombieSystem!: ZombieSystem;
    /** 頭の上の HP と MP の棒 */
    vitalsBars!: VitalsBars;
    private vitals: Vitals | null = null;
    private lastMagicAt = -Infinity;
    aoiManager!: AOIManager;
    /** デバイダー移動時のコールバック */
    onDividerMove: (() => void)[] = [];

    // ─── 部屋システム ───
    /** 現在いる部屋ID（null=ワールド中心） */
    currentBookmarkId: string | null = null;
    /** 現在のワールドID */
    currentWorldId = 0;
    /** 現在のワールド名（部屋名） */
    currentWorldName = "main";
    /** 現在のワールドのセル数 */
    get currentWorldSize(): number {
        return this.worldSizeOf(this.currentWorldId);
    }
    /** 指定ワールドのセル数 */
    worldSizeOf(worldId: number): number {
        return (GameScene.WORLD_CHUNK_COUNTS[worldId] ?? 64) * CHUNK_SIZE;
    }
    /** ブックマーク移動スタック（戻り先: ブックマークID + 座標 + ワールドID） */
    private bookmarkStack: { bookmarkId: string | null; worldId: number; x: number; z: number; ry: number }[] = [];
    /** ブックマーク移動イベント（UIPanel等が購読） */
    onMoveBookmark: ((bookmarkId: string | null) => void)[] = [];
    /** ワールド切替完了イベント（UIPanel等が購読） */
    onWorldChanged: (() => void)[] = [];
    /** チャンク同期完了イベント（ミニマップ等が購読） */
    onChunkSync: (() => void)[] = [];

    constructor(canvas: HTMLCanvasElement) {
        this.engine = new Engine(canvas, false, { stencil: true });

        this.engine.setHardwareScalingLevel(1 / window.devicePixelRatio);

        this.scene = new Scene(this.engine);

        // サブシステム初期化
        this.avatarSystem = new AvatarSystem(this.scene);
        this.spriteAvatarSystem = new SpriteAvatarSystem(this.scene);
        this.cloudSystem = new CloudSystem(this.scene, this.engine);

        this.setupScene();
        this.createObjects();
        this.setMSAA(2);

        // NPCSystem, AOIManager はcreateObjects内で初期化済み
        setupHtmlUI(this);

        this.handleResize();

        this.engine.runRenderLoop(() => {
            if (this.scene.activeCamera) {
                this.scene.render();
            }
        });

        const canvasResizeObserver = new ResizeObserver(() => {
            requestAnimationFrame(() => this.handleResize());
        });
        canvasResizeObserver.observe(canvas);
    }

    /** 初期の向きからのカメラの回転 (-π〜π) */
    private get camTurn(): number {
        return wrapAngle(this.camera.alpha - INITIAL_CAMERA_ALPHA);
    }

    private setupScene(): void {
        const _end = prof("GameScene.setupScene");
        this.camera = new ArcRotateCamera(
            "camera",
            INITIAL_CAMERA_ALPHA,
            INITIAL_CAMERA_BETA,
            10.0,
            new Vector3(0, 0.9, 0),
            this.scene
        );

        // βの可動範囲を 0(真上) ~ 80度 に限定
        this.camera.lowerBetaLimit = 0;
        this.camera.upperBetaLimit = 80 * Math.PI / 180;

        this.camera.attachControl(this.engine.getRenderingCanvas() as HTMLCanvasElement, true);

        this.camera.keysUp = [];
        this.camera.keysDown = [];
        this.camera.keysLeft = [];
        this.camera.keysRight = [];

        this.camera.lowerRadiusLimit = 2;
        this.camera.upperRadiusLimit = 200;
        this.camera.fovMode = ArcRotateCamera.FOVMODE_VERTICAL_FIXED;
        this.camera.inertia = 0;
        this.camera.useNaturalPinchZoom = true;
        // デフォルトのパン機能を無効化（自前で右ドラッグパンを実装）
        this.camera.panningSensibility = 0;
        // 右ボタン・中ボタンでの操作を無効化（右ドラッグはパン専用にする）
        this.camera._useCtrlForPanning = false;
        const pointersInput = this.camera.inputs.attached["pointers"] as any;
        if (pointersInput) {
            pointersInput.buttons = [0];  // 左ボタンのみBabylon.jsで処理
            // Babylon.js のポインター入力の onButtonDown をラップして右ボタンを無視
            const origOnButtonDown = pointersInput.onButtonDown?.bind(pointersInput);
            if (origOnButtonDown) {
                pointersInput.onButtonDown = (evt: PointerEvent) => {
                    if (evt.button === 2) return;
                    origOnButtonDown(evt);
                };
            }
        }

        this.camera.maxZ = 200;
        this.camera.fov = CAMERA_FOV;

        const hemiLight = new HemisphericLight("hemiLight", new Vector3(0, 1, 0), this.scene);
        hemiLight.intensity = 0.8;
        hemiLight.groundColor = new Color3(0.9, 0.9, 0.9);
        hemiLight.specular = new Color3(0, 0, 0);

        const dirLightFront = new DirectionalLight("dirLightFront", new Vector3(-0.5, -1.0, 1.0), this.scene);
        dirLightFront.intensity = 0.7;
        dirLightFront.specular = new Color3(1.0, 1.0, 1.0);

        this.camSpecLight = new DirectionalLight("camSpecLight", new Vector3(0, -1, 0), this.scene);
        this.camSpecLight.diffuse = new Color3(0, 0, 0);
        this.camSpecLight.specular = new Color3(0.6, 0.6, 0.6);

        const skyColor = Color3.FromHexString("#a0d7f3");
        this.scene.clearColor = new Color4(skyColor.r, skyColor.g, skyColor.b, 1.0);
        this.scene.ambientColor = new Color3(0.65, 0.65, 0.75);

        this.sceneFog = new SceneFog(this.scene);
        this.scene.fogColor = skyColor;
        this.scene.fogStart = 30.0;
        this.scene.fogEnd = this.camera.maxZ;
        _end();
    }

    // AOI変更時にAOI外のブロックメッシュを破棄し、AOI内のキャッシュ済みチャンクを描画
    refreshBlocksForAOI(): void {
        const _end = prof("GameScene.refreshBlocksForAOI");
        const aoi = this.aoiManager.lastAOI;
        if (aoi.minCX < 0) { _end(); return; }
        const CS = CHUNK_SIZE;
        const WS = this.currentWorldSize;

        // AOI外のブロックメッシュを破棄
        const toRemove: number[] = [];
        for (const key of this.blockSlotByKey.keys()) {
            const gx = Math.floor(key / WS);
            const gz = key % WS;
            const cx = Math.floor(gx / CS);
            const cz = Math.floor(gz / CS);
            if (cx < aoi.minCX || cx > aoi.maxCX || cz < aoi.minCZ || cz > aoi.maxCZ) {
                toRemove.push(key);
            }
        }
        for (const key of toRemove) this.removeBlockInstance(key);

        // AOI内のキャッシュ済みチャンクでメッシュが無いブロックを描画
        for (let cx = aoi.minCX; cx <= aoi.maxCX; cx++) {
            for (let cz = aoi.minCZ; cz <= aoi.maxCZ; cz++) {
                const ch = this.chunks.get(`${cx}_${cz}`);
                if (!ch) continue;
                const baseGX = cx * CS, baseGZ = cz * CS;
                for (let lx = 0; lx < CS; lx++) {
                    for (let lz = 0; lz < CS; lz++) {
                        const gx = baseGX + lx, gz = baseGZ + lz;
                        const mkey = gx * WS + gz;
                        if (this.blockSlotByKey.has(mkey)) continue; // 既にメッシュあり
                        const si = (lx * CS + lz) * 6;
                        const blockId = ch.cells[si] | (ch.cells[si + 1] << 8);
                        if (blockId !== 0) {
                            this.placeBlock(gx, gz, blockId, ch.cells[si + 2], ch.cells[si + 3], ch.cells[si + 4], ch.cells[si + 5]);
                        }
                    }
                }
            }
        }
        _end();
    }

    // AOI範囲内のチャンクをサーバと差分同期
    async syncAOIChunks(): Promise<void> {
        const _end = prof("GameScene.syncAOIChunks");
        try {
        const CS = CHUNK_SIZE;
        const aoi = this.aoiManager.lastAOI;
        if (aoi.minCX < 0) return; // センチネル
        const hashes: Record<string, string> = {};
        for (let cx = aoi.minCX; cx <= aoi.maxCX; cx++) {
            for (let cz = aoi.minCZ; cz <= aoi.maxCZ; cz++) {
                const key = `${cx}_${cz}`;
                const ch = this.chunks.get(key);
                hashes[key] = ch ? ch.hash.toString() : "0";
            }
        }
        const diffs = await this.nakama.syncChunks(aoi.minCX, aoi.minCZ, aoi.maxCX, aoi.maxCZ, hashes, this.currentWorldId);
        for (const d of diffs) {
            if (d.table.length !== CS * CS * 6) continue;
            const key = `${d.cx}_${d.cz}`;
            let ch = this.chunks.get(key);
            if (!ch) { ch = { cells: new Uint8Array(CS * CS * 6), hash: 0n }; this.chunks.set(key, ch); }
            const baseGX = d.cx * CS, baseGZ = d.cz * CS;
            for (let lx = 0; lx < CS; lx++) {
                for (let lz = 0; lz < CS; lz++) {
                    const si = (lx * CS + lz) * 6;
                    for (let k = 0; k < 6; k++) ch.cells[si + k] = d.table[si + k];
                    const blockId = d.table[si] | (d.table[si + 1] << 8);
                    const gx = baseGX + lx, gz = baseGZ + lz;
                    if (blockId !== 0) this.placeBlock(gx, gz, blockId, d.table[si + 2], d.table[si + 3], d.table[si + 4], d.table[si + 5]);
                    else this.placeBlock(gx, gz, 0, 0, 0, 0, 0);
                }
            }
            ch.hash = BigInt(d.hash || "0");
            this.minimapTerrain.invalidateChunk(d.cx, d.cz);
        }
        if (diffs.length > 0) {
            console.log(`syncChunks updated ${diffs.length} chunks (AOI ${aoi.minCX},${aoi.minCZ}-${aoi.maxCX},${aoi.maxCZ})`);
            for (const cb of this.onChunkSync) cb();
        }
        } finally { _end(); }
    }

    // IndexedDBからチャンクをメモリに復元（ログイン後）
    async loadChunksFromDB(userId: string): Promise<void> {
        const _end = prof("GameScene.loadChunksFromDB");
        try {
        const CS = CHUNK_SIZE;
        const CC = CHUNK_COUNT;
        try {
            const records = await loadAllChunks(userId);
            for (const rec of records) {
                const parts = rec.key.split("_");
                if (parts.length !== 2) continue;
                const cx = parseInt(parts[0], 10);
                const cz = parseInt(parts[1], 10);
                if (cx < 0 || cx >= CC || cz < 0 || cz >= CC) continue;
                if (rec.cells.length !== CS * CS * 6) continue;
                const key = `${cx}_${cz}`;
                this.chunks.set(key, { cells: new Uint8Array(rec.cells), hash: BigInt(rec.hash || "0") });
                this.dbHashes.set(key, rec.hash || "0");
            }
            this.minimapTerrain.invalidateAll();
            console.log(`ChunkDB loaded ${records.length} chunks from IndexedDB (user=${userId.slice(0, 8)})`);
        } catch (e) {
            console.warn("ChunkDB load failed:", e);
        }
        } finally { _end(); }
    }

    // ログアウト時にハッシュが変わったチャンクだけIndexedDBに保存
    saveChunksToDB(): void {
        const _end = prof("GameScene.saveChunksToDB");
        const userId = this.currentUserId;
        if (!userId) { _end(); return; }
        const dirty: ChunkRecord[] = [];
        for (const [key, ch] of this.chunks) {
            const hashStr = ch.hash.toString();
            if (hashStr !== (this.dbHashes.get(key) ?? "0")) {
                dirty.push({ key, cells: new Uint8Array(ch.cells), hash: hashStr });
                this.dbHashes.set(key, hashStr);
            }
        }
        if (dirty.length > 0) {
            saveChunks(userId, dirty).then(() => console.log(`ChunkDB saved ${dirty.length} chunks`))
                .catch(e => console.warn("ChunkDB save failed:", e));
        }
        _end();
    }

    refreshPreviewBlock(): void {
        const _end = prof("GameScene.refreshPreviewBlock");
        const pick = this.scene.pick(this.scene.pointerX, this.scene.pointerY, (mesh) => mesh.name === "ground");
        if (pick?.hit && pick.pickedPoint) {
            const px = Math.floor(pick.pickedPoint.x) + 0.5;
            const pz = Math.floor(pick.pickedPoint.z) + 0.5;
            const colorInput = document.getElementById("blockColorInput") as HTMLInputElement | null;
            const hex = colorInput?.value ?? "#3366ff";
            const r = parseInt(hex.slice(1, 3), 16) / 255;
            const g = parseInt(hex.slice(3, 5), 16) / 255;
            const b = parseInt(hex.slice(5, 7), 16) / 255;
            const opacityInput = document.getElementById("blockOpacityInput") as HTMLInputElement | null;
            const alpha = Math.min(1, Math.max(0, parseFloat(opacityInput?.value ?? "0.5")));
            this.previewMat.diffuseColor = new Color3(r, g, b);
            this.previewMat.alpha = alpha;
            this.previewBlock.position.x = px;
            this.previewBlock.position.z = pz;
            this.previewBlock.isVisible = true;
        } else {
            this.previewBlock.isVisible = false;
        }
        _end();
    }

    private initBlockInstances(): void {
        if (this.blockSrcOpaque) return;
        const cap = GameScene.BLOCK_BUF_INITIAL;

        // 不透明ソース
        // 注意: freeze() は INSTANCESCOLOR 定義のシェーダ反映を阻害するため呼ばない
        this.blockMatOpaque = new StandardMaterial("blockInstMatOpaque", this.scene);
        this.blockMatOpaque.diffuseColor = new Color3(1, 1, 1);
        this.blockMatOpaque.specularColor = new Color3(0.2, 0.2, 0.2);

        this.blockSrcOpaque = MeshBuilder.CreateBox("blockSrcOpaque", { size: 1 }, this.scene);
        this.blockSrcOpaque.material = this.blockMatOpaque;
        this.blockSrcOpaque.isPickable = false;
        this.blockSrcOpaque.alwaysSelectAsActiveMesh = true;
        this.blockSrcOpaque.thinInstanceEnablePicking = false;
        this.blockSrcOpaque.doNotSyncBoundingInfo = true;

        this.blockMatrixBufOpaque = new Float32Array(16 * cap);
        this.blockColorBufOpaque = new Float32Array(4 * cap);
        this.blockSrcOpaque.thinInstanceSetBuffer("matrix", this.blockMatrixBufOpaque, 16, false);
        this.blockSrcOpaque.thinInstanceSetBuffer("color", this.blockColorBufOpaque, 4, false);
        setThinInstanceCount(this.blockSrcOpaque, 0);

        // 半透明ソース
        this.blockMatAlpha = new StandardMaterial("blockInstMatAlpha", this.scene);
        this.blockMatAlpha.diffuseColor = new Color3(1, 1, 1);
        this.blockMatAlpha.specularColor = new Color3(0.2, 0.2, 0.2);
        this.blockMatAlpha.transparencyMode = Material.MATERIAL_ALPHABLEND;
        this.blockMatAlpha.alpha = 1.0;

        this.blockSrcAlpha = MeshBuilder.CreateBox("blockSrcAlpha", { size: 1 }, this.scene);
        this.blockSrcAlpha.material = this.blockMatAlpha;
        this.blockSrcAlpha.isPickable = false;
        this.blockSrcAlpha.alwaysSelectAsActiveMesh = true;
        this.blockSrcAlpha.thinInstanceEnablePicking = false;
        this.blockSrcAlpha.doNotSyncBoundingInfo = true;
        // VERTEXALPHA define を有効化し per-instance color の α を最終α出力に反映させる
        this.blockSrcAlpha.hasVertexAlpha = true;

        this.blockMatrixBufAlpha = new Float32Array(16 * cap);
        this.blockColorBufAlpha = new Float32Array(4 * cap);
        this.blockSrcAlpha.thinInstanceSetBuffer("matrix", this.blockMatrixBufAlpha, 16, false);
        this.blockSrcAlpha.thinInstanceSetBuffer("color", this.blockColorBufAlpha, 4, false);
        setThinInstanceCount(this.blockSrcAlpha, 0);

        // シェーダが INSTANCESCOLOR/VERTEXALPHA を含めてコンパイルされた後に freeze する。
        // 最初のインスタンスが描画されるのを待って実行（2フレーム猶予）。
        let frozenFrames = 0;
        const frozenObs = this.scene.onAfterRenderObservable.add(() => {
            const rendered = (this.blockSrcOpaque!.thinInstanceCount > 0) || (this.blockSrcAlpha!.thinInstanceCount > 0);
            if (!rendered) return;
            if (frozenFrames++ < 1) return;
            this.blockMatOpaque!.freeze();
            this.blockMatAlpha!.freeze();
            if (frozenObs) this.scene.onAfterRenderObservable.remove(frozenObs);
        });
    }

    private growBlockBuffers(alpha: boolean, newCap: number): void {
        if (alpha) {
            const oldMat = this.blockMatrixBufAlpha!;
            const oldCol = this.blockColorBufAlpha!;
            this.blockMatrixBufAlpha = new Float32Array(16 * newCap);
            this.blockColorBufAlpha = new Float32Array(4 * newCap);
            this.blockMatrixBufAlpha.set(oldMat);
            this.blockColorBufAlpha.set(oldCol);
            this.blockSrcAlpha!.thinInstanceSetBuffer("matrix", this.blockMatrixBufAlpha, 16, false);
            this.blockSrcAlpha!.thinInstanceSetBuffer("color", this.blockColorBufAlpha, 4, false);
        } else {
            const oldMat = this.blockMatrixBufOpaque!;
            const oldCol = this.blockColorBufOpaque!;
            this.blockMatrixBufOpaque = new Float32Array(16 * newCap);
            this.blockColorBufOpaque = new Float32Array(4 * newCap);
            this.blockMatrixBufOpaque.set(oldMat);
            this.blockColorBufOpaque.set(oldCol);
            this.blockSrcOpaque!.thinInstanceSetBuffer("matrix", this.blockMatrixBufOpaque, 16, false);
            this.blockSrcOpaque!.thinInstanceSetBuffer("color", this.blockColorBufOpaque, 4, false);
        }
    }

    /** 指定ブロックのスロットを非表示化（ゼロ行列）し、フリーリストに返却。ブロックが無ければ何もしない */
    private removeBlockInstance(key: number): void {
        const info = this.blockSlotByKey.get(key);
        if (!info) return;
        // 圧縮は blockSlotByKey に残る物を詰めるので、先に消す。あとで消すとスロットが空きに戻らない
        this.blockSlotByKey.delete(key);
        const buf = info.alpha ? this.blockMatrixBufAlpha! : this.blockMatrixBufOpaque!;
        const off = info.slot * 16;
        for (let i = 0; i < 16; i++) buf[off + i] = 0;
        const src = info.alpha ? this.blockSrcAlpha! : this.blockSrcOpaque!;
        src.thinInstanceBufferUpdated("matrix");
        if (info.alpha) this.blockFreeSlotsAlpha.push(info.slot);
        else this.blockFreeSlotsOpaque.push(info.slot);
        // 空きスロットが過半数を占めたらバッファを圧縮（Polys/Indices を実数に合わせる）
        const freeLen = info.alpha ? this.blockFreeSlotsAlpha.length : this.blockFreeSlotsOpaque.length;
        const count = info.alpha ? this.blockSlotCountAlpha : this.blockSlotCountOpaque;
        if (freeLen * 2 >= count && count > 0) {
            this.compactBlockSlots(info.alpha);
        }
    }

    /** 指定バケットのスロットを詰めて thinInstanceCount を実アクティブ数に揃える */
    private compactBlockSlots(alpha: boolean): void {
        const src = alpha ? this.blockSrcAlpha! : this.blockSrcOpaque!;
        const mBuf = alpha ? this.blockMatrixBufAlpha! : this.blockMatrixBufOpaque!;
        const cBuf = alpha ? this.blockColorBufAlpha! : this.blockColorBufOpaque!;
        const cap = mBuf.length / 16;
        const newMat = new Float32Array(16 * cap);
        const newCol = new Float32Array(4 * cap);
        let newSlot = 0;
        for (const [key, info] of this.blockSlotByKey) {
            if (info.alpha !== alpha) continue;
            const oldOff = info.slot * 16;
            const newOff = newSlot * 16;
            for (let i = 0; i < 16; i++) newMat[newOff + i] = mBuf[oldOff + i];
            const oldCOff = info.slot * 4;
            const newCOff = newSlot * 4;
            for (let i = 0; i < 4; i++) newCol[newCOff + i] = cBuf[oldCOff + i];
            this.blockSlotByKey.set(key, { alpha, slot: newSlot });
            newSlot++;
        }
        if (alpha) {
            this.blockMatrixBufAlpha = newMat;
            this.blockColorBufAlpha = newCol;
            this.blockFreeSlotsAlpha.length = 0;
            this.blockSlotCountAlpha = newSlot;
        } else {
            this.blockMatrixBufOpaque = newMat;
            this.blockColorBufOpaque = newCol;
            this.blockFreeSlotsOpaque.length = 0;
            this.blockSlotCountOpaque = newSlot;
        }
        src.thinInstanceSetBuffer("matrix", newMat, 16, false);
        src.thinInstanceSetBuffer("color", newCol, 4, false);
        setThinInstanceCount(src, newSlot);
    }

    placeBlock(gx: number, gz: number, blockId: number, r: number, g: number, b: number, a = 255): void {
        const _end = prof("GameScene.placeBlock");
        this.initBlockInstances();
        const ws = this.currentWorldSize;
        const key = gx * ws + gz;

        // 既存があれば解放
        this.removeBlockInstance(key);
        if (blockId === 0) { _end(); return; }

        const isAlpha = a < 255;
        let slot: number;
        if (isAlpha) {
            if (this.blockFreeSlotsAlpha.length > 0) {
                slot = this.blockFreeSlotsAlpha.pop()!;
            } else {
                const cap = this.blockMatrixBufAlpha!.length / 16;
                if (this.blockSlotCountAlpha >= cap) {
                    this.growBlockBuffers(true, cap * 2);
                }
                slot = this.blockSlotCountAlpha++;
                setThinInstanceCount(this.blockSrcAlpha!, this.blockSlotCountAlpha);
            }
        } else {
            if (this.blockFreeSlotsOpaque.length > 0) {
                slot = this.blockFreeSlotsOpaque.pop()!;
            } else {
                const cap = this.blockMatrixBufOpaque!.length / 16;
                if (this.blockSlotCountOpaque >= cap) {
                    this.growBlockBuffers(false, cap * 2);
                }
                slot = this.blockSlotCountOpaque++;
                setThinInstanceCount(this.blockSrcOpaque!, this.blockSlotCountOpaque);
            }
        }
        this.blockSlotByKey.set(key, { alpha: isAlpha, slot });

        const half = ws / 2;
        const px = gx - half + 0.5;
        const py = 0.5;
        const pz = gz - half + 0.5;

        // 平行移動行列（Babylon は column-major、translation は要素 12,13,14）
        const buf = isAlpha ? this.blockMatrixBufAlpha! : this.blockMatrixBufOpaque!;
        const off = slot * 16;
        buf[off + 0] = 1; buf[off + 1] = 0; buf[off + 2] = 0; buf[off + 3] = 0;
        buf[off + 4] = 0; buf[off + 5] = 1; buf[off + 6] = 0; buf[off + 7] = 0;
        buf[off + 8] = 0; buf[off + 9] = 0; buf[off + 10] = 1; buf[off + 11] = 0;
        buf[off + 12] = px; buf[off + 13] = py; buf[off + 14] = pz; buf[off + 15] = 1;

        const cbuf = isAlpha ? this.blockColorBufAlpha! : this.blockColorBufOpaque!;
        const coff = slot * 4;
        cbuf[coff + 0] = r / 255;
        cbuf[coff + 1] = g / 255;
        cbuf[coff + 2] = b / 255;
        cbuf[coff + 3] = a / 255;

        const src = isAlpha ? this.blockSrcAlpha! : this.blockSrcOpaque!;
        src.thinInstanceBufferUpdated("matrix");
        src.thinInstanceBufferUpdated("color");

        _end();
    }

    /** ワールド切替時に全ブロックメッシュ・チャンクキャッシュ・リモートアバター・地面をクリア/再作成 */
    /** 自分の HP と MP が届いた。null ならログアウト */
    setVitals(vitals: Vitals | null): void {
        if (vitals && this.vitals && vitals.hp < this.vitals.hp) {
            playBattleSound("hurt");
            this.spriteAvatarSystem.flash("__self__");
        }
        this.vitals = vitals;
        showVitals(vitals);
        if (vitals) this.vitalsBars.set(SELF_AVATAR_ID, toBarLevels(vitals));
        else this.vitalsBars.delete(SELF_AVATAR_ID);
    }

    /** ゾンビに魔法を撃つ。届かなければ、届く所まで歩く */
    private attackZombie(id: string): void {
        const zombie = this.zombieSystem.positionOf(id);
        if (!zombie) return;
        const me = this.playerBox.position;
        if (Math.hypot(zombie.x - me.x, zombie.z - me.z) > MAGIC_REACH) {
            const goal = approach(zombie, me, MAGIC_REACH - 1);
            this.walkTo(goal.x, goal.z);
            return;
        }
        const now = performance.now();
        if (now - this.lastMagicAt < MAGIC_INTERVAL_MS) return;
        if (this.vitals && this.vitals.mp < MAGIC_COST) {
            showToast({ text: t("zombie.no_mp"), durationMs: 2000 });
            return;
        }
        this.lastMagicAt = now;
        this.nakama.sendMagic(id).catch((e) => console.warn("GameScene.attackZombie:", e));
    }

    /** 誰かが魔法を撃った */
    showMagic(zombieId: string, sid: string): void {
        const isMine = sid === this.nakama.selfSessionId;
        const caster = isMine ? this.playerBox : this.remoteAvatars.get(sid);
        if (!caster) return;
        if (isMine) playBattleSound("magic");
        shootMagicBolt(this.scene, caster.position, () => this.zombieSystem.positionOf(zombieId));
    }

    /** 自分が初めに立つ場所 */
    private get spawnPoint(): SpawnPoint {
        return spawnPointOf(this.currentUserId ?? "");
    }

    /** ログインしたので、初めに立つ場所へ移る。ログインの前に歩いていたか、ログインし直した人は、今いる所のまま */
    leaveOrigin(): void {
        const p = this.playerBox.position;
        if (p.x !== 0 || p.z !== 0) return;
        const { x, z } = this.spawnPoint;
        p.x = x;
        p.z = z;
    }

    /** HP が尽きたので、初めに立つ場所へ戻る */
    returnToSpawn(): void {
        playBattleSound("died");
        this.vitalsBars.set(SELF_AVATAR_ID, { hp: 0, mp: 1 });
        const p = this.playerBox.position;
        const { x, z } = this.spawnPoint;
        p.x = x;
        p.z = z;
        this.targetPosition = null;
        this.clickMarker.isVisible = false;
        this.aoiManager.updateAOI();
        this.nakama.sendInitPos(p.x, p.z, this.playerBox.rotation.y, this.playerTextureUrl, this.playerCharCol, this.playerCharRow);
    }

    private clearAllBlocks(): void {
        this.blockSlotByKey.clear();
        this.blockFreeSlotsOpaque.length = 0;
        this.blockFreeSlotsAlpha.length = 0;
        this.blockSlotCountOpaque = 0;
        this.blockSlotCountAlpha = 0;
        if (this.blockSrcOpaque) {
            setThinInstanceCount(this.blockSrcOpaque, 0);
            if (this.blockMatrixBufOpaque) this.blockMatrixBufOpaque.fill(0);
        }
        if (this.blockSrcAlpha) {
            setThinInstanceCount(this.blockSrcAlpha, 0);
            if (this.blockMatrixBufAlpha) this.blockMatrixBufAlpha.fill(0);
        }
        this.chunks.clear();
        this.minimapTerrain.invalidateAll();
        // リモートアバターを破棄（ワールド切替時に旧ワールドのアバターを完全除去）
        for (const [sid, av] of this.remoteAvatars) {
            this.spriteAvatarSystem.dispose(sid);
            av.dispose();
        }
        this.remoteAvatars.clear();
        this.vitalsBars.keepOnly(SELF_AVATAR_ID);
        this.remoteTargets.clear();
        this.remoteSpeeches.clear();
        this.remoteNameUpdaters.clear();
        // 座標ツールチップをリセット（次フレームでワールドサイズに応じて再構築）
        // innerHTML をクリアするとキャッシュ済みの _elCdWorld / _elCdPos は
        // デタッチされるため、同時に参照も null 化しないと再構築ブランチが
        // スキップされ左下の部屋名・座標表示が消えたままになる。
        this._elCoordDisplay = null;
        const cd = document.getElementById("coord-display");
        if (cd) cd.innerHTML = "";
        this._elCdWorld = null;
        this._elCdPos = null;
    }

    /** 左下の部屋名と座標の幅を、同じ行の右にあるバージョン表示の手前までに収める */
    private fitCoordDisplay(coordDisplay: HTMLElement, footerVersion: HTMLElement | null): void {
        const own = coordDisplay.getBoundingClientRect();
        const version = footerVersion?.getBoundingClientRect();
        const isSameRow = !!version && version.width > 0 && version.top < own.bottom && version.bottom > own.top;
        const rightEdge = isSameRow ? version.left : window.innerWidth;
        const maxWidth = `${Math.max(0, Math.floor(rightEdge - own.left - COORD_DISPLAY_GAP_PX))}px`;
        if (coordDisplay.style.maxWidth !== maxWidth) coordDisplay.style.maxWidth = maxWidth;
    }

    /** ビルドモードをやめ、上の帯とデバッグツールのボタンを元に戻す */
    private exitBuildMode(): void {
        if (!this.buildMode) return;
        this.buildMode = false;
        const indicator = document.getElementById("build-mode-indicator");
        if (indicator) indicator.style.display = "none";
        const btn = document.getElementById("buildModeBtn") as HTMLButtonElement | null;
        if (btn) { btn.textContent = "Off"; btn.classList.add("off"); }
        this.previewBlock.isVisible = false;
    }

    /** タイル (x, z) を kind に変えるよう、サーバーに頼む。変わったタイルは、部屋の全員に差分で届く (自分にも) */
    private placeGroundTile(x: number, z: number, kind: GroundKindName): void {
        this.sendGroundEdit("placeGroundTile", (worldId) => this.nakama.setGroundTiles(worldId, [[x, z, GROUND_KIND[kind]]]));
    }

    /** from と to を角にした四角の全部を kind に変えるよう、サーバーに頼む */
    private fillGroundTiles(from: TilePosition, to: TilePosition, kind: GroundKindName): void {
        this.sendGroundEdit("fillGroundTiles", (worldId) => this.nakama.fillGroundTiles(worldId, from, to, GROUND_KIND[kind]));
    }

    /** 自分がこの部屋で最後にした地面の変更を、1 回分だけ元に戻すよう、サーバーに頼む */
    private undoGroundEdit(): void {
        this.sendGroundEdit("undoGroundEdit", (worldId) => this.nakama.undoGroundTiles(worldId), true);
    }

    /** AI の案のタイルを、地面に敷くよう、サーバーに頼む (1 枚ずつ敷くのと同じ RPC。元に戻せる) */
    private layGroundPlan(cells: readonly GroundPlanCell[]): void {
        this.sendGroundEdit("layGroundPlan", (worldId) => this.nakama.setGroundTiles(worldId, cells));
    }

    /**
     * 指示の文を送って、地面に敷く案を AI に頼む。自分のいるタイルと、カメラの向きを添える。
     * 指示の「前」は、アバターの向きではなく、画面の奥にする (見たままで頼める)
     */
    private requestGroundPlan(text: string): Promise<GroundPlanReply> {
        const tile = this.groundEditor.tileAt(this.playerBox.position);
        if (!tile) return Promise.resolve({ ok: false, reason: "failed" });
        const toward = this.camera.target.subtract(this.camera.position);
        return this.nakama.planGround(this.currentWorldId, text, tile, planForward(toward.x, toward.z));
    }

    /** 地面を変える RPC を呼び、返事から、元に戻せるかどうかを覚える。変えられなかったら、理由を知らせる */
    private sendGroundEdit(name: string, send: (worldId: number) => Promise<GroundEditReply>, isUndo = false): void {
        const worldId = this.currentWorldId;
        send(worldId)
            .then((reply) => {
                // 返事を待つ間に部屋を移ったら、前の部屋の回数は使わない
                if (reply.undoSteps !== null && worldId === this.currentWorldId) this.groundEditor.setCanUndo(reply.undoSteps > 0);
                const message = groundEditMessage(reply, isUndo);
                if (message) showToast({ text: t(message) });
            })
            .catch((e) => console.warn(`GameScene.${name}:`, e));
    }

    /** 地面メッシュを現在のワールドサイズで再作成 */
    private rebuildGround(): void {
        if (this.ground) this.ground.dispose();
        const ws = this.currentWorldSize;
        this.ground = MeshBuilder.CreateGround("ground", { width: ws, height: ws }, this.scene);
        if (!this.gridMaterial) {
            this.gridMaterial = new GridMaterial("gridMaterial", this.scene);
            this.gridMaterial.mainColor = Color3.FromHexString(GROUND_COLOR);
            this.gridMaterial.lineColor = Color3.FromHexString(GROUND_LINE_COLOR);
            this.gridMaterial.gridRatio = 1.0;
            this.gridMaterial.opacity = 1.0;
            this.gridMaterial.freeze();
        }
        this.ground.material = this.gridMaterial;
        this.ground.freezeWorldMatrix();
        this.setGroundCovered(this.isGroundCovered);
        this.buildGrid ??= new BuildGrid(this.scene, BUILD_GRID_Y);
        this.buildGrid.setRoomSize(ws);
    }

    /** タイルが全面を覆っている間は、下の平面を描かない (二重に塗らない)。isVisible を使わないのは、クリックの判定に平面を残すため */
    private setGroundCovered(isCovered: boolean): void {
        this.isGroundCovered = isCovered;
        this.ground.visibility = isCovered ? 0 : 1;
    }

    private createObjects(): void {
        this.rebuildGround();

        this.previewBlock = MeshBuilder.CreateBox("previewBlock", { size: 1 }, this.scene);
        this.previewBlock.position.y = 0.5;
        this.previewBlock.isPickable = false;
        this.previewBlock.isVisible = false;
        this.previewMat = new StandardMaterial("previewMat", this.scene);
        this.previewMat.needDepthPrePass = true;
        this.previewBlock.material = this.previewMat;

        this.hoverMarker = MeshBuilder.CreatePlane("hoverMarker", { size: 1.0 }, this.scene);
        this.hoverMarker.rotation.x = Math.PI / 2;
        this.hoverMarker.position.y = GROUND_MARK_Y;
        const hoverMat = new StandardMaterial("hoverMat", this.scene);
        hoverMat.emissiveColor = new Color3(0.5, 1.0, 0.5);
        hoverMat.alpha = 0.5;
        hoverMat.disableLighting = true;
        this.hoverMarker.material = hoverMat;
        this.hoverMarker.isPickable = false;

        this.clickMarker = MeshBuilder.CreatePlane("clickMarker", { size: 1.0 }, this.scene);
        this.clickMarker.rotation.x = Math.PI / 2;
        this.clickMarker.position.y = GROUND_MARK_Y;
        const clickMat = new StandardMaterial("clickMat", this.scene);
        clickMat.emissiveColor = new Color3(0.0, 1.0, 0.0);
        clickMat.alpha = 0.7;
        clickMat.disableLighting = true;
        this.clickMarker.material = clickMat;
        this.clickMarker.isVisible = false;
        this.clickMarker.isPickable = false;

        // プレイヤーアバター（位置制御用の不可視ボックス）
        this.playerBox = this.avatarSystem.createAvatar("tommie.jp", "/textures/pic1.ktx2", 0, 0, this.avatarDepth);
        // 旧式メッシュアバターを非表示
        this.playerBox.getChildMeshes().forEach(m => m.isVisible = false);
        // スプライトアバターを作成
        this.spriteAvatarSystem.createAvatar(
            "__self__", this.playerTextureUrl, this.playerCharCol, this.playerCharRow, 0, 0, ""
        ).catch(e => console.error("Failed to create player sprite avatar:", e));

        // NPCシステム
        this.npcSystem = new NPCSystem(this.avatarSystem);
        this.npcSystem.setAvatarDepth(this.avatarDepth);
        // NPC メッシュ・タイマーは setEnabled(true) で遅延生成

        // AI の NPC（位置はサーバーが決める）
        this.aiNpcSystem = new AiNpcSystem(
            this.spriteAvatarSystem,
            this.remoteSpeeches,
            (worldId) => this.nakama.getNpcs(worldId),
            (npc) => showToast({ text: t("npc.ai_notice").replaceAll("{name}", npc.name).replaceAll("{callName}", npc.callName) }),
            (npcId) => this.nakama.sendNpcNotice(npcId),
        );

        // 宝物（位置と、取れるかどうかはサーバーが決める）
        this.treasureSystem = new TreasureSystem(
            () => new TreasureBox(this.scene, {
                name: () => t("treasure.name"),
                found: (gold) => t("treasure.found").replaceAll("{gold}", formatNumber(gold)),
                foundByOther: (gold) => t("treasure.foundByOther").replaceAll("{gold}", formatNumber(gold)),
                rest: (sec) => t("treasure.rest").replaceAll("{sec}", formatNumber(sec)),
            }, matchMedia("(hover: none)").matches, (max) => this.sightDistance(max)),
            (worldId) => this.nakama.getTreasures(worldId),
            (id) => this.nakama.claimTreasure(id),
            (gold) => {
                playTreasureSound();
                this.showOwnGold(gold);
            },
            () => playTreasureSound(true),
        );

        // 景色（木、焚き火、看板など。置き場所はサーバーが決める）
        const natureUrl = (name: string) => `/models/nature/${name}.glb`;
        /** 飾りの種類 → 1 種類だけの GLB のモデル。ミニマップに描く形を、ここから取る */
        const sceneryModels: Record<string, SceneryModel> = {};
        const sceneryModel = (kind: string, url: string, regionSize?: number | null) => {
            this.sceneryUrls.set(kind, url);
            return sceneryModels[kind] = new SceneryModel(this.scene, url, regionSize);
        };
        const natureModel = (name: string) => sceneryModel(name, natureUrl(name));
        const playerPosition = () => this.playerBox.position;
        const seeThroughModel = (kind: string, name = kind) => new SeeThroughView(this.scene, sceneryModel(kind, natureUrl(name), null), playerPosition);
        /** 飾りの種類 → その種類のモデルが入った、まとめた GLB。ミニマップに描く形を、ここから取る */
        const kitUrls: Record<string, string> = {};
        const kitView = (kind: string, url: string, regionSize?: number | null, leaves?: typeof loadLeafTexture | null) => {
            kitUrls[kind] = url;
            this.sceneryUrls.set(kind, url);
            return new NatureKitView(this.scene, url, regionSize, leaves);
        };
        const createLabel = (anchor: TransformNode) => new TreasureLabel(this.scene, anchor);
        // 模様を貼らない前の木と見比べるときは、?tree=plain を付けて開く
        const leafTexture = new URLSearchParams(location.search).get("tree") === "plain" ? null : loadLeafTexture;
        const sceneryKinds = new SceneryKinds({
            tree: new SeeThroughView(this.scene, kitView("tree", KIT_URL, TREE_REGION_SIZE, leafTexture), playerPosition, MOSTLY_HIDDEN),
            oak: seeThroughModel("oak", "tree_oak"), // 見本市だけで使う
            well: seeThroughModel("well"),
            board: new SeeThroughView(this.scene, new BoardView(this.scene, boardText), playerPosition),
            campfire: new CampfireView(this.scene, natureModel("campfire"), new CampfireSound(), playerPosition),
            kit: new SeeThroughView(this.scene, kitView("kit", KIT_URL), playerPosition, MOSTLY_HIDDEN),
            item: new TorchView(this.scene, kitView("item", ITEMS_URL)),
            town: new SeeThroughView(this.scene, kitView("town", TOWN_URL, null), playerPosition),
            tile: kitView("tile", TILES_URL), // 見本市だけで使う。地面に敷く分は GroundTileView が描く
            chest: sceneryModel("chest", TREASURE_MODEL_URL), // 見本市だけで使う。取れる宝箱は TreasureBox が描く
            ...Object.fromEntries(
                ["flower", "sign", "stump", "rock", "mushroom", "fence", "lantern", "barrel"].map((name) => [name, natureModel(name)]),
            ),
        });
        // 絵を貼らない前の地面と見比べるときは、?ground=kenney を付けて開く
        const groundAtlasUrl = new URLSearchParams(location.search).get("ground") === "kenney" ? null : PIPOYA_GROUND_URL;
        // ミニマップに描く地形。絵は、3D の表示と同じ GLB と画像から作る
        this.minimapTerrain = new MinimapTerrain(
            () => this.currentWorldSize,
            (cx, cz) => this.chunks.get(`${cx}_${cz}`)?.cells,
            new MinimapShapes({
                loadKit: (url) => loadKitShapes(this.scene, url),
                kitUrls,
                tilesUrl: TILES_URL,
                loadPictures: groundAtlasUrl === null ? null : (cells) => loadAtlasPictures(groundAtlasUrl, cells),
                models: {
                    board: () => Promise.resolve(boardTopShape()),
                    ...Object.fromEntries(Object.entries(sceneryModels).map(([kind, model]) => [kind, () => model.loadTopShape()])),
                },
                isGrass: isKitGrass,
                isLeaf: isLeafColor,
                onLoaded: () => this.minimapTerrain.invalidateSprites(),
            }),
        );
        this.scenerySystem = new ScenerySystem(
            new SignView(
                this.scene, sceneryKinds, createLabel, nearbyText, playerPosition,
                ({ kind }) => READ_DISTANCES[kind] ?? SAMPLE_READ_DISTANCE,
            ),
            (worldId) => this.nakama.getScenery(worldId),
            (items) => this.minimapTerrain.setScenery(items),
        );
        this.avatarHover = new AvatarHover(this.scene, [this.spriteAvatarSystem, this.npcSystem], (max) => this.sightDistance(max), createLabel);
        // マウスの下にアバターがいる間は、名前を出すのを待っている間も、その後ろの物の名前を出さない
        const scenery = { pick: (ray: Ray) => this.avatarHover.isOverName ? null : this.scenerySystem.pick(ray) };
        this.sceneryHover = new SceneryHover(this.scene, scenery, createLabel, sceneryName);
        new DevHoverInfo(
            this.scene, () => this.describeHovered(),
            () => this.avatarHover.labelTop ?? this.treasureSystem.hoveredLabelTop ?? this.sceneryHover.labelTop,
        );

        // 地面のタイル（草・道・川の絵柄。敷く場所はサーバーが決める）
        const groundTileView = new GroundTileView(
            this.scene, () => this.currentWorldSize, GROUND_COLOR, (isCovered) => this.setGroundCovered(isCovered), TILES_URL, groundAtlasUrl,
        );
        this.groundTileSystem = new GroundTileSystem(
            { // 3D の地面と、ミニマップの両方に描く
                set: (ground) => {
                    this.minimapTerrain.setGround(ground);
                    return groundTileView.set(ground);
                },
                patch: (ground, changed) => {
                    this.minimapTerrain.patchGround(ground, changed);
                    return groundTileView.patch(ground, changed);
                },
            },
            (worldId) => this.nakama.getGroundTiles(worldId),
            (canEdit) => this.onGroundCanEdit?.(canEdit),
            (steps) => this.groundEditor?.setCanUndo(steps > 0),
            (canPlan) => {
                if (!canPlan) this.groundPlanner?.discard(); // 部屋を出たら、待っている案も下見もやめる
                this.onGroundCanPlan?.(canPlan);
            },
        );
        this.groundPlanner = new GroundPlanner(
            (text) => this.requestGroundPlan(text),
            (cells) => this.layGroundPlan(cells),
            new GroundPlanPreview(this.scene, GROUND_PLAN_Y, () => this.groundTileSystem.tileSize),
            undefined,
            () => this.currentWorldId,
        );
        this.groundEditor = new GroundEditor(
            this.scene, GROUND_EDIT_Y, () => this.groundTileSystem.tileSize, () => this.currentWorldSize,
            (x, z, kind) => this.placeGroundTile(x, z, kind),
            (from, to, kind) => this.fillGroundTiles(from, to, kind),
            () => this.undoGroundEdit(),
        );
        this.groundEditor.listen((kind) => {
            if (kind !== null && this.buildMode) this.exitBuildMode();
            if (kind === null) this.groundPlanner.discard(); // 編集をやめたら、待っている案も下見もやめる
            this.buildGrid?.setVisible(this.isBuildMode || kind !== null); // タイル 1 枚 (4 マス) ごとの線が、敷く所の目安になる
            this.cloudSystem.setHidden(kind !== null); // 上から見下ろして敷くのに、雲が邪魔になる
            this.sceneFog.setHidden(kind !== null); // 遠くが霞むと、離れた所に敷いたタイルが見えない
            if (kind !== null) {
                this.hoverMarker.isVisible = false;
                this.previewBlock.isVisible = false;
            }
        });

        // ゾンビ（位置も HP もサーバーが決める）
        this.vitalsBars = new VitalsBars(this.scene, [this.spriteAvatarSystem, this.npcSystem]);
        this.zombieSystem = new ZombieSystem(
            this.spriteAvatarSystem,
            this.vitalsBars,
            () => this.currentWorldId,
            () => t("zombie.name"),
            () => showToast({ text: t("zombie.hint") }),
        );

        // AOIマネージャー
        this.aoiManager = new AOIManager(
            this.scene, this.nakama,
            () => ({ x: this.playerBox.position.x, z: this.playerBox.position.z }),
            () => { this.refreshBlocksForAOI(); this.syncAOIChunks().catch((e) => console.warn("GameScene:", e)); }
        );

        // ネームタグ & 吹き出し
        const playerNameTag = this.avatarSystem.createNameTag(this.playerBox, "tommie.jp✅️");
        // スプライトアバターが有効ならメッシュ側の名前タグ・吹き出しを非表示
        playerNameTag.plane.isVisible = false;
        this.updatePlayerNameTag = (name: string, color?: string, suffix?: string) => {
            playerNameTag.update(name);
            // スプライトアバターの名前タグも更新
            const sprNameUpdate = this.spriteAvatarSystem.getNameUpdate("__self__");
            if (sprNameUpdate) sprNameUpdate(name, color, suffix);
            // 右上表示用にフルラベルを保存
            this.selfNameLabel = suffix ? name + suffix : name;
        };
        // メッシュ側の吹き出しはスプライトアバター使用時は作成しない（二重表示防止）
        this.updatePlayerSpeech = (text: string) => {
            const sprSpeechUpdate = this.spriteAvatarSystem.getSpeechUpdate("__self__");
            if (sprSpeechUpdate) sprSpeechUpdate(text);
        };

        // 雲: DebugOverlay の dbgCloud Cookie 読み取り時に遅延生成（setEnabled → create）

        // 座標ラベル
        this.createCoordinateLabels();

        // デバッグオーバーレイ
        setupDebugOverlay(this);

        // キーボード入力
        window.addEventListener("keydown", (e) => {
            const activeElement = document.activeElement;
            if (activeElement && (activeElement.tagName === "INPUT" || activeElement.tagName === "TEXTAREA" || activeElement.tagName === "SELECT")) {
                return;
            }

            if (!e.key) return;
            const key = e.key.toLowerCase();
            this.inputMap[key] = true;

            if (["w", "a", "s", "d", "q", "e", "x", "escape", " ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
                this.targetPosition = null;
                if (this.clickMarker) this.clickMarker.isVisible = false;
            }
        });

        window.addEventListener("keyup", (e) => {
            if (!e.key) return;
            const key = e.key.toLowerCase();
            this.inputMap[key] = false;
            if (key === "b" && document.activeElement?.tagName !== "TEXTAREA" && document.activeElement?.tagName !== "INPUT") {
                this.buildMode = !this.buildMode;
                const indicator = document.getElementById("build-mode-indicator");
                if (indicator) {
                    indicator.style.display = this.buildMode ? "" : "none";
                    if (this.buildMode) indicator.textContent = t("buildmode.indicator");
                }
                const btn = document.getElementById("buildModeBtn") as HTMLButtonElement | null;
                if (btn) {
                    btn.textContent = this.buildMode ? "On" : "Off";
                    btn.classList.toggle("off", !this.buildMode);
                }
                if (this.buildMode) this.refreshPreviewBlock();
                else this.previewBlock.isVisible = false;
            }
            if (key === "escape" && this.buildMode) {
                this.buildMode = false;
                const indicator = document.getElementById("build-mode-indicator");
                if (indicator) indicator.style.display = "none";
                const btn = document.getElementById("buildModeBtn") as HTMLButtonElement | null;
                if (btn) { btn.textContent = "Off"; btn.classList.add("off"); }
                this.previewBlock.isVisible = false;
            }
        });

        document.getElementById("build-mode-indicator")?.addEventListener("click", () => this.exitBuildMode());

        // ビルドモード: ネイティブ canvas click でブロック設置/撤去
        const _canvas = this.engine.getRenderingCanvas();
        if (_canvas) {
            _canvas.addEventListener("click", (_e: MouseEvent) => {
                if (this.tappedPlayerId !== null) {
                    const id = this.tappedPlayerId;
                    this.tappedPlayerId = null;
                    if (id === SELF_AVATAR_ID) this.openAvatarPanel();
                    else this.onPlayerTapped?.(id);
                    return;
                }
                if (!this.buildMode) return;
                const pick = this.scene.pick(this.scene.pointerX, this.scene.pointerY, (mesh) => mesh.name === "ground");
                if (pick?.hit && pick.pickedPoint) {
                    const ws = this.currentWorldSize;
                    const half = ws / 2;
                    const gx = Math.floor(pick.pickedPoint.x + half);
                    const gz = Math.floor(pick.pickedPoint.z + half);
                    if (gx >= 0 && gx < ws && gz >= 0 && gz < ws) {
                        const CS = CHUNK_SIZE;
                        const ccx = Math.floor(gx / CS), ccz = Math.floor(gz / CS);
                        const clx = gx % CS, clz = gz % CS;
                        const csi = (clx * CS + clz) * 6;
                        const cch = this.chunks.get(`${ccx}_${ccz}`);
                        const curId = cch ? (cch.cells[csi] | (cch.cells[csi+1] << 8)) : 0;
                        const blockId = curId === 0 ? 1 : 0;
                        const colorInput = document.getElementById("blockColorInput") as HTMLInputElement | null;
                        const hex = colorInput?.value ?? "#3366ff";
                        const r = parseInt(hex.slice(1, 3), 16);
                        const g = parseInt(hex.slice(3, 5), 16);
                        const b = parseInt(hex.slice(5, 7), 16);
                        const opacityInput = document.getElementById("blockOpacityInput") as HTMLInputElement | null;
                        const opacity = Math.min(1, Math.max(0, parseFloat(opacityInput?.value ?? "0.5")));
                        const a = Math.round(opacity * 255);
                        this.nakama.setBlock(gx, gz, blockId, r, g, b, a).catch((e) => console.warn("GameScene:", e));
                    }
                }
            });
        }

        this.scene.onPointerObservable.add((pointerInfo) => {
            if (pointerInfo.type === PointerEventTypes.POINTERDOWN) this.tappedPlayerId = null;
            if (pointerInfo.type === PointerEventTypes.POINTERMOVE) {
                const pick = this.scene.pick(
                    this.scene.pointerX,
                    this.scene.pointerY,
                    (mesh) => mesh.name === "ground"
                );

                if (this.groundEditor.isOn) {
                    // 地面の編集中は、1 マスの印の代わりに、タイル 1 枚分の枠を出す
                    this.groundEditor.hover(pick?.hit ? pick.pickedPoint : null);
                    this.hoverMarker.isVisible = false;
                    this.previewBlock.isVisible = false;
                } else if (pick && pick.hit && pick.pickedPoint) {
                    const px = Math.floor(pick.pickedPoint.x) + 0.5;
                    const pz = Math.floor(pick.pickedPoint.z) + 0.5;
                    this.hoverMarker.position.x = px;
                    this.hoverMarker.position.z = pz;
                    this.hoverMarker.isVisible = true;
                    if (this.buildMode) this.refreshPreviewBlock();
                    else this.previewBlock.isVisible = false;
                } else {
                    this.hoverMarker.isVisible = false;
                    this.previewBlock.isVisible = false;
                }
            }

            // 続けて速くタップすると、Babylon は 2 回目をダブルタップとして知らせる。地面の編集中は、それも 1 回のタップとして扱う
            // (扱わないと、速く敷いたときに 1 枚おきに抜け、四角の 2 つ目の角も決まらない)
            const isQuickSecondTap = pointerInfo.type === PointerEventTypes.POINTERDOUBLETAP && this.groundEditor.isOn;
            if (pointerInfo.type === PointerEventTypes.POINTERTAP || isQuickSecondTap) {
                if (this.buildMode) return; // ビルドモードはネイティブ click で処理
                // 右クリックはパン操作なので移動しない
                if (pointerInfo.event && (pointerInfo.event as PointerEvent).button === 2) return;
                if (this.groundEditor.isOn) {
                    // 地面の編集中は、歩かずに、タップした所のタイルを変える。木や宝箱の上をタップしても、その下の地面を選ぶ
                    const ground = this.scene.pick(this.scene.pointerX, this.scene.pointerY, (mesh) => mesh.name === "ground");
                    this.groundEditor.tap(ground?.hit ? ground.pickedPoint : null, isQuickSecondTap);
                    return;
                }
                const isFinger = (pointerInfo.event as PointerEvent).pointerType !== "mouse";
                // 指の長押しで名前や情報を出したときは、指を離しても、歩いたり開いたりしない。Babylon は、長く押していてもタップとして知らせる
                if (isFinger && this.isHoverShown) return;
                const playerId = this.findTappedPlayer();
                // 板の後ろの遠くにいるゾンビや宝箱より、手前の掲示板を先に調べる。プレイヤーが板より手前にいれば、開かない
                if (playerId === null && this.openTappedBoard()) return;
                const zombieId = this.zombieSystem.tap((x, z) => tapMissPx(this.scene, ZOMBIE_TARGET, x, z));
                if (zombieId) {
                    this.attackZombie(zombieId);
                    return;
                }
                if (playerId !== null) {
                    // ここで開くと、スマホでは続く click が、開いたパネルの中を押してしまう。click が来てから開く
                    this.tappedPlayerId = playerId;
                    return;
                }
                // 指のタップは、名前を出して、箱の隣まで歩く
                const chest = isFinger ? this.treasureSystem.tap((x, z) => tapMissPx(this.scene, CHEST_TARGET, x, z)) : null;
                if (chest) {
                    const beside = besideChest(chest, this.playerBox.position);
                    this.walkTo(beside.x, beside.z);
                    return;
                }
                const pick = pointerInfo.pickInfo;
                if (pick && pick.hit && pick.pickedMesh && pick.pickedMesh.name === "ground" && pick.pickedPoint) {
                    // 通常クリック → 移動
                    this.walkTo(pick.pickedPoint.x, pick.pickedPoint.z);
                }
            }
        });

        // レンダーループ
        let coordCounter = 29; // 初回フレームで即座にフッター位置を調整
        this.scene.onBeforeRenderObservable.add(() => {
            const _t0 = performance.now();
            const deltaTime = this.engine.getDeltaTime() / 1000;

            const currentPos = this.playerBox.position;
            const moveDist = this.moveSpeed * deltaTime;

            let isKeyboardMoving = false;
            const moveDirection = this._tmpMoveDir.setAll(0);

            const forward = this.camera.getDirection(Vector3.Forward());
            forward.y = 0;
            forward.normalize();

            const right = this.camera.getDirection(Vector3.Right());
            right.y = 0;
            right.normalize();

            if (this.inputMap["w"] || this.inputMap["arrowup"]) moveDirection.addInPlace(forward);
            if (this.inputMap["s"] || this.inputMap["arrowdown"]) moveDirection.subtractInPlace(forward);
            if (this.inputMap["d"] || this.inputMap["e"] || this.inputMap["arrowright"]) moveDirection.addInPlace(right);
            if (this.inputMap["a"] || this.inputMap["q"] || this.inputMap["arrowleft"]) moveDirection.subtractInPlace(right);

            if (moveDirection.lengthSquared() > 0) {
                isKeyboardMoving = true;
                moveDirection.normalize();

                this.playerBox.position.addInPlace(moveDirection.scale(moveDist));

                const targetAngle = Math.atan2(moveDirection.x, moveDirection.z) + Math.PI;
                const diff = wrapAngle(targetAngle - this.playerBox.rotation.y);
                this.playerBox.rotation.y += diff * Math.min(1.0, 15.0 * deltaTime);

                const now = performance.now();
                if (now - this.lastKeyboardSendTime >= 100) {
                    this.lastKeyboardSendTime = now;
                    const p = this.playerBox.position;
                    this.nakama.sendMoveTarget(p.x, p.z, this.camTurn).catch((e) => console.warn("GameScene:", e));
                    this.aoiManager.updateAOI();
                }
            }

            if (!isKeyboardMoving && this.targetPosition) {
                const target = this._tmpTarget.set(this.targetPosition.x, currentPos.y, this.targetPosition.z);
                const distance = Vector3.Distance(currentPos, target);

                if (distance > moveDist) {
                    target.subtractToRef(currentPos, this._tmpDirection);
                    const direction = this._tmpDirection.normalize();
                    this.playerBox.position.addInPlace(direction.scale(moveDist));

                    const targetAngle = Math.atan2(direction.x, direction.z) + Math.PI;
                    const diff = wrapAngle(targetAngle - this.playerBox.rotation.y);
                    this.playerBox.rotation.y += diff * Math.min(1.0, 15.0 * deltaTime);

                    if (this.camAutoRotate) {
                        const moveAngle = Math.atan2(direction.x, direction.z);
                        const destAlpha = -moveAngle - Math.PI / 2;

                        const alphaDiff = wrapAngle(destAlpha - this.camera.alpha);
                        this.camera.alpha += alphaDiff * Math.min(1.0, 2.0 * deltaTime);
                    }
                } else {
                    this.playerBox.position.copyFrom(target);
                    this.targetPosition = null;
                    this.clickMarker.isVisible = false;
                }
                // キーボード移動と同じスロットルで現在位置をサーバへ送信
                const now = performance.now();
                if (now - this.lastKeyboardSendTime >= 100) {
                    this.lastKeyboardSendTime = now;
                    const p = this.playerBox.position;
                    this.nakama.sendMoveTarget(p.x, p.z, this.camTurn).catch((e) => console.warn("GameScene:", e));
                }
                this.aoiManager.updateAOI();
            }

            // ワールド境界内にクランプ（セル中央 -half+0.5 〜 half-0.5）
            const halfWorld = this.currentWorldSize / 2;
            const p = this.playerBox.position;
            const wMin = -halfWorld + 0.5;
            const wMax = halfWorld - 0.5;
            if (p.x < wMin) p.x = wMin;
            else if (p.x > wMax) p.x = wMax;
            if (p.z < wMin) p.z = wMin;
            else if (p.z > wMax) p.z = wMax;

            const _t1 = performance.now();
            // リモートアバターを目標位置へ移動（視錐台カリング付き）
            const frustumPlanes = this.scene.frustumPlanes;
            for (const [sid, av] of this.remoteAvatars) {
                const tgt = this.remoteTargets.get(sid);
                if (!tgt) continue;
                const isSprite = this.spriteAvatarSystem.has(sid);
                const dx = tgt.x - av.position.x, dz = tgt.z - av.position.z;
                const dist = dx * dx + dz * dz;
                if (dist <= 0.0025) continue; // 0.05^2
                // 視錐台外のアバターは位置をテレポート（補間スキップ）
                if (!isSprite && frustumPlanes && (av as Mesh).isInFrustum && !(av as Mesh).isInFrustum(frustumPlanes)) {
                    av.position.x = tgt.x;
                    av.position.z = tgt.z;
                    continue;
                }
                const d = Math.sqrt(dist);
                const step = Math.min(this.moveSpeed * deltaTime, d);
                av.position.x += (dx / d) * step;
                av.position.z += (dz / d) * step;
                if (isSprite) {
                    // スプライトの場合: スプライト位置を同期（回転は不要、updateAnimationで方向処理）
                    this.spriteAvatarSystem.syncPosition(sid, av.position.x, av.position.z);
                } else {
                    // メッシュの場合: 回転を補間
                    const targetAngle = Math.atan2(dx, dz) + Math.PI;
                    const diff = wrapAngle(targetAngle - av.rotation.y);
                    av.rotation.y += diff * Math.min(1.0, 15.0 * deltaTime);
                }
            }

            // スプライトアバターのアニメーション更新
            const camAlpha = this.camera.alpha;
            // 自分のスプライトアバター
            if (this.spriteAvatarSystem.has("__self__")) {
                this.spriteAvatarSystem.syncPosition("__self__", this.playerBox.position.x, this.playerBox.position.z);
                this.spriteAvatarSystem.updateAnimation("__self__", camAlpha);
            }
            // リモートのスプライトアバター
            for (const [sid] of this.remoteAvatars) {
                if (this.spriteAvatarSystem.has(sid)) {
                    this.spriteAvatarSystem.updateAnimation(sid, camAlpha);
                }
            }

            const _t2 = performance.now();
            // NPC アニメーション
            this.npcSystem.update(deltaTime);
            this.aiNpcSystem.update(deltaTime, camAlpha, this.playerBox.position.x, this.playerBox.position.z);
            this.zombieSystem.update(deltaTime, camAlpha, this.playerBox.position.x, this.playerBox.position.z);
            this.treasureSystem.update(this.playerBox.position.x, this.playerBox.position.z);
            this.vitalsBars.update(deltaTime, performance.now());

            this.camSpecLight.direction = this.camera.getDirection(Vector3.Forward());

            // フレームプロファイル集計（10フレーム移動平均）
            const _t3 = performance.now();
            const pM = _t1 - _t0, rA = _t2 - _t1, nC = _t3 - _t2, tT = _t3 - _t0;

            // DevTools Timings レーンへの mark/measure
            if (this.profiling) {
                performance.mark('frame-start');
                performance.measure('playerMove', { start: _t0, end: _t1 });
                performance.measure('remoteAvatars', { start: _t1, end: _t2 });
                performance.measure('npc', { start: _t2, end: _t3 });
                performance.measure('frame-total', { start: _t0, end: _t3 });
                // 履歴に記録（リングバッファ、O(1)）
                this._profileRing[this._profileRingIdx] = { ts: _t0, playerMove: pM, remoteAvatars: rA, npc: nC, total: tT, avatarCount: this.remoteAvatars.size };
                this._profileRingIdx = (this._profileRingIdx + 1) % this._profileRing.length;
                if (this._profileRingLen < this._profileRing.length) this._profileRingLen++;
            }

            const acc = this._profileAccum;
            acc.playerMove += pM;
            acc.remoteAvatars += rA;
            acc.npc += nC;
            acc.total += tT;
            acc.frames++;
            if (acc.frames >= 10) {
                const n = acc.frames;
                this.frameProfile = {
                    playerMove: acc.playerMove / n,
                    remoteAvatars: acc.remoteAvatars / n,
                    npc: acc.npc / n,
                    total: acc.total / n,
                };
                acc.playerMove = acc.remoteAvatars = acc.npc = acc.total = acc.frames = 0;
            }

            // 座標表示の更新（30フレームごと）
            if (++coordCounter >= 30) {
                coordCounter = 0;
                if (!this._elCoordDisplay) this._elCoordDisplay = document.getElementById("coord-display");
                const cd = this._elCoordDisplay;
                if (cd) {
                    const p = this.playerBox.position;
                    const coordHalf = this.currentWorldSize / 2;
                    const x3 = String(Math.round(p.x) + coordHalf).padStart(4, "\u2007");
                    const z3 = String(Math.round(p.z) + coordHalf).padStart(4, "\u2007");
                    // DOM要素は初回のみ構築、以降はテキスト更新のみ（ホバー点滅防止）
                    if (!this._elCdWorld || !this._elCdPos) {
                        const ws = this.currentWorldSize;
                        const ch = ws / 2;
                        cd.innerHTML = `<span id="cd-server" class="dev-only" title="接続先のサーバーの URL"></span><span id="cd-world" title="現在の部屋\nタップで部屋一覧を表示"></span><span id="cd-pos" title="座標位置（X, Z）\nプレイヤーの現在地を示します。\n中央: (${ch}, ${ch})\n原点 (0, 0): ワールドの右上（北東）\nワールドの範囲: (0, 0)〜(${ws - 1}, ${ws - 1})\nワールドの大きさ: ${formatNumber(ws)} × ${formatNumber(ws)}"></span>`;
                        // Nakama は画面と同じオリジンにある (NakamaService の host / port)
                        const serverEl = document.getElementById("cd-server");
                        if (serverEl) serverEl.textContent = location.origin;
                        document.getElementById("cd-world")?.addEventListener("click", () => {
                            document.getElementById("menu-rooms")?.click();
                        });
                        this._elCdWorld = document.getElementById("cd-world");
                        this._elCdPos = document.getElementById("cd-pos");
                    }
                    const worldText = this.currentWorldName; // 入りきらない分は、CSS が「…」で省く
                    const posText = `(${x3}, ${z3})`;
                    if (this._elCdWorld && this._elCdWorld.textContent !== worldText) this._elCdWorld.textContent = worldText;
                    if (this._elCdPos && this._elCdPos.textContent !== posText) this._elCdPos.textContent = posText;
                }
                // フッター位置を送信ボタン / セリフ入力に合わせる（座標非表示でも実行）
                if (!this._elFooterVersion) this._elFooterVersion = document.getElementById("app-footer-version");
                if (!this._elSendBtn) this._elSendBtn = document.getElementById("sendBtn");
                if (this._elFooterVersion && this._elSendBtn) {
                    const sr = this._elSendBtn.getBoundingClientRect();
                    this._elFooterVersion.style.right = (window.innerWidth - sr.right) + "px";
                }
                if (cd) this.fitCoordDisplay(cd, this._elFooterVersion);
            }

        });

        // カメラをキャラ追従（パンオフセット付き）で毎フレーム更新
        if (this.camera && this.playerBox) {
            this.camera.setTarget(this.playerBox.position.add(this.panOffset));

            // 右ドラッグでパンオフセットを操作
            const canvas = this.engine.getRenderingCanvas()!;
            canvas.addEventListener("pointerdown", (e: PointerEvent) => {
                if (e.button === 2) {
                    this.isPanning = true;
                    this.panLastX = e.clientX;
                    this.panLastY = e.clientY;
                    canvas.setPointerCapture(e.pointerId);
                    e.stopImmediatePropagation();
                }
            }, true);
            const screenMargin = 0.15;
            // 仮オフセットでのプレイヤーの正規化スクリーン座標を計算
            const playerScreenPos = (testOffset: Vector3): { nx: number; ny: number } => {
                const testTarget = this.playerBox.position.add(testOffset);
                const alpha = this.camera.alpha;
                const beta = this.camera.beta;
                const radius = this.camera.radius;
                testTarget.y += targetLift(radius);
                const camX = testTarget.x + radius * Math.sin(beta) * Math.cos(alpha);
                const camY = testTarget.y + radius * Math.cos(beta);
                const camZ = testTarget.z + radius * Math.sin(beta) * Math.sin(alpha);
                const camPos = new Vector3(camX, camY, camZ);
                const vm = Matrix.LookAtLH(camPos, testTarget, Vector3.Up());
                const pm = this.camera.getProjectionMatrix();
                const vp = this.camera.viewport.toGlobal(
                    this.engine.getRenderWidth(),
                    this.engine.getRenderHeight()
                );
                const sp = Vector3.Project(this.playerBox.position, vm, pm, vp);
                return { nx: sp.x / this.engine.getRenderWidth(), ny: sp.y / this.engine.getRenderHeight() };
            };
            const isPlayerInScreen = (testOffset: Vector3): boolean => {
                const { nx, ny } = playerScreenPos(testOffset);
                return nx >= screenMargin && nx <= 1 - screenMargin &&
                       ny >= screenMargin && ny <= 1 - screenMargin;
            };
            const screenDistFromCenter = (testOffset: Vector3): number => {
                const { nx, ny } = playerScreenPos(testOffset);
                return (nx - 0.5) ** 2 + (ny - 0.5) ** 2;
            };

            // captureフェーズでBabylon.jsより先にイベントを捕捉
            canvas.addEventListener("pointermove", (e: PointerEvent) => {
                if (!this.isPanning) return;
                // 右ドラッグ中はBabylon.jsにイベントを渡さない（ズーム防止）
                e.stopImmediatePropagation();
                const dx = e.clientX - this.panLastX;
                const dy = e.clientY - this.panLastY;
                this.panLastX = e.clientX;
                this.panLastY = e.clientY;

                // カメラの右方向・前方向をXZ平面で計算（コンテンツ移動方式）
                const camPos = this.camera.position;
                const camTarget = this.camera.target;
                const fwdX = camTarget.x - camPos.x;
                const fwdZ = camTarget.z - camPos.z;
                const fwdLen = Math.sqrt(fwdX * fwdX + fwdZ * fwdZ) || 1;
                const fnX = fwdX / fwdLen;
                const fnZ = fwdZ / fwdLen;
                const rnX = -fnZ;
                const rnZ = fnX;
                const sensitivity = this.camera.radius * 0.001;
                const newX = this.panOffset.x + (dx * rnX + dy * fnX) * sensitivity;
                const newZ = this.panOffset.z + (dx * rnZ + dy * fnZ) * sensitivity;

                // 仮オフセットでプレイヤーが画面内に収まるか、
                // 現在より画面中央に近づく方向なら許可
                const testOffset = this._tmpPanTest.set(newX, 0, newZ);
                const inScreen = isPlayerInScreen(testOffset);
                const movesTowardCenter = !inScreen && (() => {
                    const cur = screenDistFromCenter(this.panOffset);
                    const nxt = screenDistFromCenter(testOffset);
                    return nxt < cur;
                })();
                if (inScreen || movesTowardCenter) {
                    this.panOffset.x = newX;
                    this.panOffset.z = newZ;
                }
            }, true);  // capture phase
            canvas.addEventListener("pointerup", (e: PointerEvent) => {
                if (e.button === 2) {
                    this.isPanning = false;
                    canvas.releasePointerCapture(e.pointerId);
                    e.stopImmediatePropagation();
                }
            }, true);
            // ポインタがキャンバス外で失われた場合のフォールバック
            canvas.addEventListener("lostpointercapture", () => {
                this.isPanning = false;
            });
            canvas.addEventListener("contextmenu", (e: Event) => { e.preventDefault(); });

            // 毎フレームカメラターゲットを更新（target を直接書き換えて alpha/beta を維持）
            this.scene.onBeforeRenderObservable.add(() => {
                const p = this.playerBox.position;
                this.camera.target.x = p.x + this.panOffset.x;
                this.camera.target.y = p.y + targetLift(this.camera.radius);
                this.camera.target.z = p.z + this.panOffset.z;
            });
        }
    }

    /** ログインしたとき、部屋の掲示板のうち、まだ見ていない文か、前に見たときから変わった文を、大きく出す。何枚もあれば、サーバーの並びの先頭から 1 枚だけ出し、残りは次のログインに回す。表示名の入力中なら、閉じるのを待つ。もう何か書き始めていたら、じゃまをしない */
    async showBoardOnLogin(): Promise<void> {
        await waitForOtherModals();
        const board = this.scenerySystem.findAll("board").find(isBoardNew); // 待つ間にログアウトしていたら、もうない
        const isTyping = document.activeElement?.matches("input:enabled, textarea:enabled") ?? false;
        if (board && !isTyping) this.openBoard(board);
    }

    /** タップした所に掲示板の文があれば、大きく出す。透けているときと裏からは、向こうの地面へ歩けるよう、開かない */
    private openTappedBoard(): boolean {
        const ray = this.scene.createPickingRay(this.scene.pointerX, this.scene.pointerY, null, this.camera);
        const hit = this.scenerySystem.pick(ray);
        if (!hit?.isExact || hit.item.kind !== "board" || hit.isFaded || !isReadingSide(hit.item, ray)) return false;
        this.openBoard(hit.item);
        return true;
    }

    /** マウスの先で、向こうを隠す物 (景色の物か、不透明なブロック) までの距離。maxDistance までになければ Infinity。薄く透けている物は数えない */
    private sightDistance(maxDistance: number): number {
        const ray = this.scene.createPickingRay(this.scene.pointerX, this.scene.pointerY, null, this.camera);
        const hit = this.scenerySystem.pick(ray);
        if (hit?.isExact && !hit.isFaded && hit.distance <= maxDistance) return hit.distance;
        const ws = this.currentWorldSize;
        return distanceToBlock(ray, maxDistance, (x, z) => {
            const [gx, gz] = [x + ws / 2, z + ws / 2];
            return gx >= 0 && gx < ws && gz >= 0 && gz < ws && this.blockSlotByKey.get(gx * ws + gz)?.alpha === false;
        });
    }

    /** タップした所の、いちばん手前にいるのがプレイヤーなら、その ID。自分は、ログイン前ならアバターを選べないので数えない */
    private findTappedPlayer(): string | null {
        const id = this.avatarHover.pick()?.id ?? null;
        if (id === SELF_AVATAR_ID) return this.nakama.selfSessionId ? id : null;
        return id !== null && this.remoteAvatars.has(id) ? id : null;
    }

    /** マウスを載せて止めた (指なら長押しした) 物の、名前か情報を出している */
    private get isHoverShown(): boolean {
        if (this.avatarHover.isLabelShown || this.sceneryHover.isLabelShown || this.treasureSystem.hovered) return true;
        return document.body.classList.contains("dev-mode") && this.describeHovered() !== null;
    }

    /** 開発者モードで出す、マウスを載せて止めた物の情報 */
    private describeHovered(): readonly InfoRow[] | null {
        const ws = this.currentWorldSize;
        const avatarId = this.avatarHover.hoveredId;
        if (avatarId !== null) return this.describeAvatar(avatarId);
        const chest = this.treasureSystem.hovered;
        if (chest) return treasureRows(chest, ws, TREASURE_MODEL_URL);
        const item = this.sceneryHover.hoveredItem;
        const { all } = this.scenerySystem;
        return item && sceneryRows(item, all.indexOf(item), all.length, ws, this.sceneryUrls.get(item.kind));
    }

    private describeAvatar(id: string): readonly InfoRow[] | null {
        const ws = this.currentWorldSize;
        const at = (this.spriteAvatarSystem.bodyOf(id) ?? this.npcSystem.bodyOf(id))?.center;
        if (!at) return null;
        const npc = this.aiNpcSystem.find(id);
        if (npc) return aiNpcRows(npc, at, ws);
        const zombie = this.zombieSystem.infoOf(id);
        if (zombie) return zombieRows(zombie, at, ws);
        const sessionId = id === SELF_AVATAR_ID ? this.nakama.selfSessionId : id;
        return (sessionId && this.describePlayer?.(sessionId, at)) || otherAvatarRows(id, at, ws);
    }

    /** アバター選択を開く。メニューの項目は押すたびに開け閉めするので、閉じているときだけ押す */
    private openAvatarPanel(): void {
        if (document.getElementById("avatar-panel")?.style.display === "none") document.getElementById("menu-avatar")?.click();
    }

    private openBoard(board: SceneryItem): void {
        if (openBoardPanel(boardText(board))) markBoardSeen(board);
    }

    /** (x, z) のマスの中央へ歩き始める */
    private walkTo(x: number, z: number): void {
        const hw = this.currentWorldSize / 2;
        const snappedX = Math.max(-hw + 0.5, Math.min(hw - 0.5, Math.floor(x) + 0.5));
        const snappedZ = Math.max(-hw + 0.5, Math.min(hw - 0.5, Math.floor(z) + 0.5));
        this.targetPosition = new Vector3(snappedX, 0, snappedZ);
        this.clickMarker.position.x = snappedX;
        this.clickMarker.position.z = snappedZ;
        this.clickMarker.isVisible = true;
        // 現在位置を送信
        const cp = this.playerBox.position;
        this.nakama.sendMoveTarget(cp.x, cp.z, this.camTurn).catch((e) => console.warn("GameScene:", e));
        this.aoiManager.updateAOI();
    }

    setMSAA(samples: number): void {
        const _end = prof("GameScene.setMSAA");
        if (samples <= 1) {
            if (this.renderingPipeline) {
                this.renderingPipeline.dispose();
                this.renderingPipeline = null;
            }
        } else {
            if (!this.renderingPipeline) {
                this.renderingPipeline = new DefaultRenderingPipeline("defaultPipeline", false, this.scene, [this.camera]);
            }
            this.renderingPipeline.samples = samples;
        }
        _end();
    }

    private createCoordinateLabels(): void {
        const step = 10;
        const range = 50;
        for (let x = -range; x <= range; x += step) this.createSingleLabel(x, 0, "(" + x + ",0)");
        for (let z = -range; z <= range; z += step) if (z !== 0) this.createSingleLabel(0, z, "(0," + z + ")");
    }

    private createSingleLabel(x: number, z: number, labelText: string): void {
        const plane = MeshBuilder.CreatePlane("coordLabel_" + x + "_" + z, { width: 1.0, height: 1.0 }, this.scene);
        plane.rotation.x = Math.PI / 2;
        plane.position.set(x, GROUND_MARK_Y + 0.01, z);
        plane.isPickable = false;
        plane.freezeWorldMatrix();

        const texture = AdvancedDynamicTexture.CreateForMesh(plane, 256, 256, false);
        const bg = new Rectangle();
        bg.width = "100%"; bg.height = "100%";
        bg.background = "rgba(255,255,255,0.50)";
        bg.cornerRadius = 12;
        texture.addControl(bg);
        const text = new TextBlock();
        text.text = labelText;
        text.color = "#FF0000";
        text.fontSize = "50px";
        bg.addControl(text);
    }

    private handleResize(): void {
        this.engine.resize();
        if (this.scene && this.scene.activeCamera) {
            this.scene.render();
        }
    }

    applyAvatarDepth(): void {
        const _end = prof("GameScene.applyAvatarDepth");
        this.npcSystem.setAvatarDepth(this.avatarDepth);
        const npcs = [this.npcSystem.npc001, this.npcSystem.npc002, this.npcSystem.npc003]
            .filter((m): m is import("@babylonjs/core").Mesh => !!m);
        const avatars = [this.playerBox, ...npcs, ...this.remoteAvatars.values()];
        this.avatarSystem.applyAvatarDepth(avatars, this.avatarDepth);
        _end();
    }

    clampToViewport(el: HTMLElement): void {
        const _end = prof("GameScene.clampToViewport");
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // ① 位置をクランプ
        const r0 = el.getBoundingClientRect();
        const newLeft = Math.max(0, Math.min(r0.left, vw - r0.width));
        const newTop  = Math.max(0, Math.min(r0.top,  vh - r0.height));
        if (newLeft !== r0.left) { el.style.left = newLeft + "px"; el.style.right = "auto"; }
        if (newTop  !== r0.top)  el.style.top   = newTop  + "px";
        // ② 位置調整後に再取得し、右端・下端がはみ出す分だけサイズを縮める
        const r = el.getBoundingClientRect();
        if (r.right  > vw) el.style.width  = Math.max(100, vw - r.left) + "px";
        if (r.bottom > vh) el.style.height = Math.max(60,  vh - r.top)  + "px";
        _end();
    }

    // ─── 部屋切替（同一 Match 内、テレポート） ───

    /** ワールドごとのチャンク数（サーバー応答で動的に更新） */
    static WORLD_CHUNK_COUNTS: Record<number, number> = {
        0: 64,  // デフォルトワールド（初期値）
    };

    /** 部屋の固定座標。ここに無い部屋では、人ごとに決まった場所 (spawnPoint) に出る */
    static readonly BOOKMARK_POSITIONS: Record<string, { x: number; z: number }> = {
        room_park:    { x: -400, z: -400 },
        room_beach:   { x: -400, z:  400 },
        room_night:   { x:  400, z: -400 },
    };

    /** ブックマークに移動（現在地をスタックに PUSH してテレポート） */
    moveBookmark(bookmarkId: string, pos?: { x: number; z: number }, worldId?: number): void {
        // 現在地をスタックに PUSH
        this.bookmarkStack.push({
            bookmarkId: this.currentBookmarkId,
            worldId: this.currentWorldId,
            x: this.playerBox.position.x,
            z: this.playerBox.position.z,
            ry: this.playerBox.rotation.y,
        });

        this.currentBookmarkId = bookmarkId;

        // ワールド切替
        const newWorldId = worldId ?? this.currentWorldId;
        const p = pos ?? GameScene.BOOKMARK_POSITIONS[bookmarkId] ?? this.spawnPoint;
        this.playerBox.position.x = p.x;
        this.playerBox.position.z = p.z;
        this.targetPosition = null;

        if (newWorldId !== this.currentWorldId) {
            this.currentWorldId = newWorldId;
            this.clearAllBlocks();
            this.zombieSystem.clear();
            // マッチ leave → join（非同期）
            this.nakama.changeWorldMatch(newWorldId).then((info) => {
                GameScene.WORLD_CHUNK_COUNTS[newWorldId] = info.chunkCountX;
                this.aoiManager.chunkCount = info.chunkCountX;
                this.aoiManager.lastAOI = { minCX: -1, minCZ: -1, maxCX: -1, maxCZ: -1 };
                this.rebuildGround();
                this.aoiManager.updateAOI();
                this.nakama.sendInitPos(p.x, p.z, this.playerBox.rotation.y, this.playerTextureUrl, this.playerCharCol, this.playerCharRow);
                for (const cb of this.onWorldChanged) cb();
            });
        } else {
            this.aoiManager.updateAOI();
            this.nakama.sendInitPos(p.x, p.z, this.playerBox.rotation.y, this.playerTextureUrl, this.playerCharCol, this.playerCharRow);
        }
        for (const cb of this.onMoveBookmark) cb(bookmarkId);
    }

    /** スタックから POP して前の部屋/座標に戻る */
    undoMoveBookmark(): boolean {
        const prev = this.bookmarkStack.pop();
        if (!prev) return false;

        this.currentBookmarkId = prev.bookmarkId;

        this.playerBox.position.x = prev.x;
        this.playerBox.position.z = prev.z;
        this.playerBox.rotation.y = prev.ry;
        this.targetPosition = null;

        // ワールド切替
        if (prev.worldId !== this.currentWorldId) {
            this.currentWorldId = prev.worldId;
            this.clearAllBlocks();
            this.zombieSystem.clear();
            this.nakama.changeWorldMatch(prev.worldId).then((info) => {
                GameScene.WORLD_CHUNK_COUNTS[prev.worldId] = info.chunkCountX;
                this.aoiManager.chunkCount = info.chunkCountX;
                this.aoiManager.lastAOI = { minCX: -1, minCZ: -1, maxCX: -1, maxCZ: -1 };
                this.rebuildGround();
                this.aoiManager.updateAOI();
                this.nakama.sendInitPos(prev.x, prev.z, prev.ry, this.playerTextureUrl, this.playerCharCol, this.playerCharRow);
                for (const cb of this.onWorldChanged) cb();
            });
        } else {
            this.aoiManager.updateAOI();
            this.nakama.sendInitPos(prev.x, prev.z, prev.ry, this.playerTextureUrl, this.playerCharCol, this.playerCharRow);
        }
        for (const cb of this.onMoveBookmark) cb(prev.bookmarkId);
        return true;
    }

    /** スタックが空でないか（「もとに戻る」ボタン表示用） */
    get canUndoMoveBookmark(): boolean {
        return this.bookmarkStack.length > 0;
    }
}
