/** カメラの縦の視野角 */
export const CAMERA_FOV = 60 * Math.PI / 180;
/** カメラの初めの傾き (0 が真上) */
export const INITIAL_CAMERA_BETA = Math.PI / 2.5;
/** 初めの傾きで、アバターの足元が映る高さ (画面の上から)。まん中より下げて、進む先の地面を広く見せる */
export const AVATAR_SCREEN_Y = 0.6;

const LIFT_PER_RADIUS = (() => {
    const slope = 2 * (AVATAR_SCREEN_Y - 0.5) * Math.tan(CAMERA_FOV / 2);
    return slope / (Math.sin(INITIAL_CAMERA_BETA) - slope * Math.cos(INITIAL_CAMERA_BETA));
})();

/**
 * カメラが狙う点を、アバターの足元からどれだけ上げるか。狙う点が画面のまん中に来るので、上げた分だけアバターが下に映る。
 * 距離に比例させ、ズームしても同じ高さに映す。真上から見下ろすときは、ずれない
 */
export const targetLift = (radius: number): number => radius * LIFT_PER_RADIUS;
