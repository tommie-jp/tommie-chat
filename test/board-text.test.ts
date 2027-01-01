import { describe, expect, test } from "vitest";
import { PAPER_HEIGHT, PAPER_WIDTH, drawBoardText, type BoardContext } from "../src/BoardText";
import { en } from "../src/i18n/en";
import { ja } from "../src/i18n/ja";

/** 全角は文字の大きさと同じ、半角は 0.56 倍の幅とみなす、描いた物を覚える canvas */
function fakeContext() {
    const texts: { text: string; x: number; y: number; px: number; right: number; color: string }[] = [];
    const hearts: { x: number; y: number }[] = [];
    const pictures: { x: number; y: number; right: number; bottom: number }[] = [];
    const px = () => Number(/(\d+)px/.exec(ctx.font)![1]);
    const measure = (text: string) => [...text].reduce((sum, c) => sum + (c.charCodeAt(0) < 256 ? 0.56 : 1), 0) * px();
    const ctx = {
        fillStyle: "", font: "", textAlign: "", textBaseline: "",
        fillRect: () => {}, beginPath: () => {}, bezierCurveTo: () => {}, fill: () => {},
        drawImage: (_: unknown, x: number, y: number, w: number, h: number) => { pictures.push({ x, y, right: x + w, bottom: y + h }); },
        moveTo: (x: number, y: number) => { hearts.push({ x, y }); },
        measureText: (text: string) => ({ width: measure(text) }),
        fillText: (text: string, x: number, y: number) => { texts.push({ text, x, y, px: px(), right: x + measure(text), color: ctx.fillStyle }); },
    };
    return { ctx: ctx as unknown as BoardContext, texts, hearts, pictures };
}
const picture = {} as CanvasImageSource;

describe("drawBoardText", () => {
    test.each([["日本語", ja], ["英語", en]])("広場の文は、%sでも紙からはみ出さず、遠くから読める大きさになる", (_, messages) => {
        const { ctx, texts, hearts } = fakeContext();
        drawBoardText(ctx, messages["board.plaza"], picture);
        expect(texts).toHaveLength(5);
        for (const { text, x, y, right, px } of texts) {
            expect(x, text).toBeGreaterThan(0);
            expect(right, text).toBeLessThan(PAPER_WIDTH);
            expect(y - px / 2, text).toBeGreaterThan(0);
            expect(y + px / 2, text).toBeLessThan(PAPER_HEIGHT);
            expect(px, text).toBeGreaterThanOrEqual(56); // 幅 7 マスの紙で 0.3 マス
        }
        expect(hearts).toHaveLength(1);
    });

    test.each(["board.controls", "board.controls.touch"] as const)("操作の文 (%s) は、どの言語でも 4 行で、遠くから読める大きさになる", (key) => {
        for (const messages of [ja, en]) {
            const { ctx, texts } = fakeContext();
            drawBoardText(ctx, messages[key], picture);
            expect(texts).toHaveLength(4);
            for (const { text, px, right } of texts) {
                expect(px, text).toBeGreaterThanOrEqual(56);
                expect(right, text).toBeLessThan(PAPER_WIDTH);
            }
        }
    });

    test("行を左右の中央にそろえ、上から順に並べる", () => {
        const { ctx, texts } = fakeContext();
        drawBoardText(ctx, "ああああ\nい", null);
        for (const { x, right } of texts) expect(x + right).toBeCloseTo(PAPER_WIDTH);
        expect(texts[0].y).toBeLessThan(texts[1].y);
        expect(texts[0].color).not.toBe(texts[1].color); // 見出しだけ色を変える
    });

    test("画像は見出しの下の左に貼り、文と重ねない", () => {
        const { ctx, texts, pictures } = fakeContext();
        drawBoardText(ctx, ja["board.plaza"], picture);
        const [drawn] = pictures;
        expect(drawn.x).toBeGreaterThan(0);
        expect(drawn.right).toBeLessThan(PAPER_WIDTH / 2);
        expect(drawn.bottom).toBeLessThan(PAPER_HEIGHT);
        expect(drawn.right - drawn.x).toBeCloseTo(drawn.bottom - drawn.y); // 縦横の比を変えない
        expect(texts[0].y + texts[0].px / 2).toBeLessThan(drawn.y);
        for (const { text, x } of texts.slice(1)) expect(x, text).toBeGreaterThan(drawn.right);
    });

    test.each(["❤", "❤\uFE0F"])("ハート (%s) は、文字ではなく絵として、文の続きの位置に描く", (heart) => {
        const { ctx, texts, hearts } = fakeContext();
        drawBoardText(ctx, `注意${heart}よ`, null);
        expect(texts.map(({ text }) => text)).toEqual(["注意", "よ"]);
        expect(hearts).toHaveLength(1);
        expect(hearts[0].x).toBeGreaterThan(texts[0].right);
        expect(hearts[0].x).toBeLessThan(texts[1].x);
    });
});
