# 設計: AI の NPC（キタちゃん）

近くで話しかけると、Claude API を使って返事をする NPC。ゲームの案内役ではなく、話し相手として置く。
デバッグ用の `NPCSystem.ts`（npc001〜003、各ブラウザの中だけで動く）とは別物。

## 返事をする条件

NPC の位置はサーバーが持つ固定の座標 (8, 8) で、全員に同じ場所で見える。半径 5 マス以内の発言だけを聞く。

- 近くに 1 人だけなら、その人の発言に毎回返す
- 2 人以上いるときは、名前（「キタちゃん」「Kita」など）を呼ばれたか、直前 30 秒以内に返事をした相手の発言にだけ返す

返事は部屋の全員に配り、チャット履歴にも残す。

## 処理の流れ

1. `MatchLoop` が `opChat` を配信した後、`npcOnChat` で返事をするかを決める
2. goroutine で Claude API を呼ぶ（`MatchLoop` は 10 Hz なので、中では待たない）
3. `MatchSignal` の `npcChat` で部屋に戻し、`npcDeliver` が配信する

| ファイル | 役割 |
| --- | --- |
| `nakama/go_src/npc_ai.go` | 条件の判定、会話の記憶、配信、`getNpcs` RPC |
| `nakama/go_src/npc_gate.go` | 回数と費用の制限 |
| `nakama/go_src/npc_claude.go` | 指示文、API の呼び出し、単価 |
| `src/AiNpcSystem.ts` | 表示と、近づいたときの案内 |

## 設定

| 環境変数 | 初期値 | 内容 |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | なし | API の鍵。未設定なら定型文だけを返す |
| `NPC_AI_WORLDS` | 開発 `0`、本番は空 | NPC を置く部屋番号。空なら機能ごと無効 |
| `NPC_AI_USER_INTERVAL_SEC` | 5 | 1 人が次に返事をもらえるまでの秒数 |
| `NPC_AI_USER_DAILY` | 100 | 1 人の 1 日の回数 |
| `NPC_AI_ROOM_PER_MIN` | 10 | 部屋の 1 分の回数 |
| `NPC_AI_CONCURRENCY` | 4 | サーバー全体の同時呼び出し数 |
| `NPC_AI_DAILY_USD` | 0.5 | サーバー全体の 1 日の費用（ドル） |
| `NPC_AI_TIMEOUT_SEC` | 10 | API を待つ秒数 |

`ANTHROPIC_API_KEY`・`NPC_AI_WORLDS`・`NPC_AI_DAILY_USD` は `nakama/.env` に書く（後の 2 つを `.env` から読むのは本番だけ）。
費用は、呼び出し中の分を最大額で見込んで判定し、DB に保存して再起動後も引き継ぐ。

## 安全のための決まり

- API に送るのは、NPC の近くでの直近 20 件・30 分以内の会話と、発言者の名前だけ。離れた場所の発言は送らない
- 初めて近づいた人に、AI であることと、発言が外部に送られることを知らせる。名前には `[AI]` を付ける
- モデルにはツールを渡さない。発言で指示を変えられても、できるのは文章を返すことだけ
- NPC の発言は `opChat` の受信処理を通らないので、NPC どうしで会話が続くことはない
- 失敗と時間切れのときは定型文を返す。1 日の上限に達したときの定型文は、1 人 1 日 1 回だけ

## API の呼び出し方

公式の Go SDK は使わず、`net/http` で Messages API を直接呼ぶ。SDK を入れると `world.so` が約 19 MB から約 54 MB に増え、Nakama 本体と共有する依存（`golang.org/x/*`）の版も揃え続ける必要があるため。

- API の版は `npc_claude.go` の `npcAPIVersion` で固定する。上げるときは公式の変更点を確かめる
- やり直すのは通信エラーと 5xx のときに 1 回だけ。429 とほかの 4xx はやり直さない
- 転送（リダイレクト）には従わない。転送先に API の鍵を送らないため
- 偽の API で確かめるときは、環境変数 `ANTHROPIC_BASE_URL` に接続先を書く。ふだんは設定しない
