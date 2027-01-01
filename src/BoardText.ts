/** 掲示板の紙の大きさ (ドット)。縦横の比は、BoardView の紙と index.html の .board-modal-paper も合わせる */
export const PAPER_WIDTH = 1280;
export const PAPER_HEIGHT = 544;
/** 紙の左に貼る画像 */
const PICTURE_URL = "/img/board-girl.png";

const PAPER_COLOR = "#fff8e1";
const PICTURE_FRAME_COLOR = "#ffffff";
const PICTURE_EDGE_COLOR = "#c9b48a";
const TITLE_COLOR = "#b3261e";
const TEXT_COLOR = "#3b2a1a";
const HEART_COLOR = "#e0244a";
const FAMILY = "sans-serif";
const PADDING = 36;
/** 画像のまわりの、写真のような白いふち */
const PICTURE_FRAME = 10;
/** 1 行の高さのうち、文字の大きさの割合 */
const TEXT_IN_LINE = 0.82;
/** 太字の文の幅を測る大きさ。ここから、紙に収まる大きさへ縮める */
const MEASURE_PX = 100;

/** 文の中の絵文字のハート。端末ごとに色や形が違うので、文字ではなく絵として描く。後ろに付く「絵文字で出す」印も一緒に扱う */
const HEART = /(❤\uFE0F?)/;

export type BoardContext = Pick<
    CanvasRenderingContext2D,
    | "fillStyle" | "font" | "textAlign" | "textBaseline" | "fillRect" | "fillText" | "measureText"
    | "beginPath" | "moveTo" | "bezierCurveTo" | "fill" | "drawImage"
>;

const fontOf = (px: number): string => `bold ${px}px ${FAMILY}`;

let loading: Promise<HTMLImageElement | null> | null = null;

/** 紙に貼る画像。1 回だけ読む。読めなければ null で、次に呼ばれたときに読み直す */
export function loadBoardPicture(): Promise<HTMLImageElement | null> {
    return loading ??= new Promise((resolve) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => {
            console.warn(`BoardText: ${PICTURE_URL} を読み込めないため、掲示板に画像を貼りません`);
            loading = null;
            resolve(null);
        };
        image.src = PICTURE_URL;
    });
}

/**
 * 掲示板の紙に文と画像を描く。文は改行で分けてあり、1 行目は紙の幅いっぱいの見出し。
 * 画像は見出しの下の左に貼り、残りの文をその右に置く。画像がなければ、文を紙のまん中に置く
 */
export function drawBoardText(ctx: BoardContext, text: string, picture: CanvasImageSource | null): void {
    ctx.fillStyle = PAPER_COLOR;
    ctx.fillRect(0, 0, PAPER_WIDTH, PAPER_HEIGHT);

    const lines = text.split("\n").map((line) => line.split(HEART).filter((part) => part !== ""));
    const lineHeight = (PAPER_HEIGHT - PADDING * 2) / lines.length;
    const right = PAPER_WIDTH - PADDING;
    const pictureSize = picture ? lineHeight * (lines.length - 1) : 0;
    const textLeft = picture ? PADDING * 2 + pictureSize : PADDING;
    const leftOf = (i: number): number => (i === 0 ? PADDING : textLeft);
    if (picture) drawPicture(ctx, picture, PADDING, PADDING + lineHeight, pictureSize);

    ctx.font = fontOf(MEASURE_PX);
    const fits = lines.map((parts, i) => (MEASURE_PX * (right - leftOf(i))) / widthOf(ctx, parts, MEASURE_PX));
    const px = Math.floor(Math.min(lineHeight * TEXT_IN_LINE, ...fits));

    ctx.font = fontOf(px);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    lines.forEach((parts, i) => {
        let x = (leftOf(i) + right - widthOf(ctx, parts, px)) / 2;
        const y = PADDING + lineHeight * (i + 0.5);
        for (const part of parts) {
            if (HEART.test(part)) {
                drawHeart(ctx, x, y, px);
            } else {
                ctx.fillStyle = i === 0 ? TITLE_COLOR : TEXT_COLOR;
                ctx.fillText(part, x, y);
            }
            x += partWidth(ctx, part, px);
        }
    });
}

const partWidth = (ctx: BoardContext, part: string, px: number): number => (HEART.test(part) ? px : ctx.measureText(part).width);

const widthOf = (ctx: BoardContext, parts: readonly string[], px: number): number =>
    parts.reduce((sum, part) => sum + partWidth(ctx, part, px), 0);

/** 左上が (x, y) の、1 辺 size の四角に、白いふちを付けて貼る */
function drawPicture(ctx: BoardContext, picture: CanvasImageSource, x: number, y: number, size: number): void {
    ctx.fillStyle = PICTURE_EDGE_COLOR;
    ctx.fillRect(x - 2, y - 2, size + 4, size + 4);
    ctx.fillStyle = PICTURE_FRAME_COLOR;
    ctx.fillRect(x, y, size, size);
    const inner = size - PICTURE_FRAME * 2;
    ctx.drawImage(picture, x + PICTURE_FRAME, y + PICTURE_FRAME, inner, inner);
}

/** 左の端が x、上下のまん中が y の、幅 px のます目に、ハートを描く */
function drawHeart(ctx: BoardContext, x: number, y: number, px: number): void {
    const at = (dx: number, dy: number): [number, number] => [x + px * (0.5 + dx), y + px * dy];
    ctx.fillStyle = HEART_COLOR;
    ctx.beginPath();
    ctx.moveTo(...at(0, 0.4));
    ctx.bezierCurveTo(...at(-0.62, -0.02), ...at(-0.38, -0.5), ...at(0, -0.2));
    ctx.bezierCurveTo(...at(0.38, -0.5), ...at(0.62, -0.02), ...at(0, 0.4));
    ctx.fill();
}
