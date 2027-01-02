# E2E テスト (Playwright)

## 概要

Playwright を使ったブラウザ E2E テスト。
実際のブラウザ（Chromium headless）でページを開き、ログインフローやコンソールログを自動検証する。

## 既存テストとの棲み分け

| テスト種別 | ツール | 対象 |
| --- | --- | --- |
| プロトコル整合性 | Vitest + nakama-js (`npm run test`) | snd/rcv、AOI、同接 |
| E2E / UI 動作 | Playwright (`npm run test:e2e`) | ログインフロー、UI 表示、コンソールエラー検出 |
| シェルスクリプト | `test/doTest-*.sh` | サーバ再起動込みの結合テスト |

## 実行方法

```bash
# 通常実行（失敗時のみスクリーンショット/動画保存）
npm run test:e2e

# トレース付き実行（操作の詳細を記録）
npm run test:e2e:trace

# トレース閲覧
npx playwright show-trace test/e2e/results/<テスト名>/trace.zip
```

## 前提条件

- Nakama サーバが起動済み (`docker compose up -d`)
- Vite dev サーバは Playwright が 3100 番で自動起動する。`npm run dev`（3000 番）が動いていても、並べて起動できる

| 環境変数 | 説明 | デフォルト |
| --- | --- | --- |
| `E2E_PORT` | Vite を起動するポート | `3100` |
| `E2E_BASE_URL` | 起動済みのサーバーに向けるときの URL。指定すると Vite を起動しない | なし |

3100 番を別のアプリが使っていると、つながずに失敗する。その場合は `E2E_PORT` で変える。

## ファイル構成

```text
playwright.config.ts          設定ファイル（ポート 3100、Chromium headless）
test/e2e/
  helpers.ts                  共通ヘルパー（ログイン待ち、表示名ダイアログと掲示板を閉じる、RPC、後片付けの呼び出し）
  cleanup.ts                  テストが作った部屋とアカウントを消す処理
  login-flow.spec.ts          ログインフロー
  logout-relogin.spec.ts      ログアウト → 再ログイン
  chat-send-receive.spec.ts   2 ページ間のチャット送受信
  room-move.spec.ts           部屋の作成と移動
  room-delete-button.spec.ts  スマホの部屋一覧で、X が横スクロールなしで見えて押せる
  ground-edit-button.spec.ts  ☰ の隣のボタンで、地面の編集を始めたりやめたりする
  minimap-terrain.spec.ts     ミニマップに道と飾りが描かれ、道を敷くとその所だけが描き変わる
  room-name-footer.spec.ts    左下の長い部屋名と、開発者モードのサーバーの URL
  avatar-fallback.spec.ts     存在しないアバター画像の代替表示
  name-after-avatar-change.spec.ts  名前を決めてからアバターを変えても、相手の画面に名前が残る
  avatar-tap.spec.ts          自分のアバターを押すとアバター選択、ほかの人ならプレイヤーリストが開き、アバターに載せると名前（開発者モードでは情報も）が出る
  vitals-bars.spec.ts         魔法を撃つと、自分とほかの人の画面に MP の棒が出る。設定で常に出せる
  othello-join-toast.spec.ts  リバーシの参加通知
  othello-toast-tap.spec.ts   参加通知のタップ
  url-ot-param.spec.ts        URL パラメータ ?ot
  version-check.spec.ts       古い画面の自動の読み込み直しと、更新のお知らせ
  results/                    スクリーンショット・動画・トレース（.gitignore 済み）
  report/                     HTML レポート（.gitignore 済み）
```

## 現在のテスト

### login-flow.spec.ts

| テスト名 | 内容 |
| --- | --- |
| 自動ログイン | `/` を開く → 自動ログイン完了 → コンソールエラーなし |
| 手動ログイン | `/?login` を開く → フォーム入力 → ボタンクリック → ログイン完了 |

検証項目:

- canvas (`#renderCanvas`) が表示される
- ログイン後に `#login-row` が非表示になる
- チャット入力欄 (`#chatInput`) が表示される
- コンソールに `snd Connect` / `snd Login` / `snd getWorldMatch` / `snd initPos` が出力される
- `console.error` が出ていない

## テスト追加のおすすめ候補

優先度順:

1. **モバイルレイアウト** — viewport 切替でスクリーンショット比較
2. **テーマ切替** — `body.theme-dark` の CSS 回帰チェック

## テストの書き方

```typescript
import { expect, openAndLogin, test } from "./helpers";

test("テスト名", async ({ page }) => {
  // コンソールログ収集
  const logs: { type: string; text: string }[] = [];
  page.on("console", (msg) => {
    logs.push({ type: msg.type(), text: msg.text() });
  });

  // ページを開き、自動ログインの完了まで待つ
  await openAndLogin(page);

  // 要素の確認
  await expect(page.locator("#renderCanvas")).toBeVisible();

  // エラーチェック
  const errors = logs.filter((l) => l.type === "error");
  expect(errors).toHaveLength(0);
});
```

- 初回ログインでは「表示名を設定」ダイアログと、大きく出た掲示板が、順に画面を覆う。`openAndLogin()` は、操作の邪魔になったら「スキップ」と「閉じる」を押すように設定する
- ボタンなどでログインを始めるときは `waitForLogin(page, () => button.click())` を使う。操作のあとで待ち始めると、ログイン完了のログを取り逃がすことがある
- `test` と `expect` は `@playwright/test` でなく `./helpers` から読み込む。`helpers` の `test` は、次の後片付けをする

## 後片付け

テストが 1 件終わるたびに（失敗したときも）、そのテストが作った部屋とアカウントを消す。

- `waitForLogin()` がログインの要求を控えておき、画面を閉じたあとで、そのアカウントにログインし直して、自分の部屋、自分のアカウントの順に消す。ほかの人のデータには触れない
- 消せなかったときはテストを失敗にせず、`E2E の後片付けに失敗` という警告を出す
- 途中で Ctrl+C を押すと、そのとき実行していたテストの分は残る

## 設定詳細

`playwright.config.ts` の主要設定:

| 項目 | 値 | 説明 |
| --- | --- | --- |
| `baseURL` | `http://localhost:3100` | E2E 専用の Vite dev サーバ |
| `headless` | `true` | WSL 環境のためヘッドレス実行 |
| `timeout` | 60 秒 | テスト全体のタイムアウト |
| `workers` | `1` | サーバーを共有するため、1 件ずつ順に実行 |
| `screenshot` | `only-on-failure` | 失敗時のみスクリーンショット保存 |
| `video` | `retain-on-failure` | 失敗時のみ動画保存 |
| `webServer.command` | `npx vite --no-open --port 3100 --strictPort --bypass-lock` | テスト時に dev サーバを自動起動。`--bypass-lock` は `npm run dev` と並べて起動するため |
| `webServer.reuseExistingServer` | `false` | 同じポートの別アプリにつながるのを防ぐ |
