#!/usr/bin/env python3
"""
Claude とひよこ (行優先で最初の合法手を打つ内蔵 CPU) を対局させ、強さを測る実験。

検討メモ: ~/47-etc-idea/docs/18-tommieChatのリバーシでClaudeと対戦する.md

使い方:
  pip install anthropic
  python claude_vs_hiyoko.py --dry-run --games 4                # API を呼ばずに動作確認
  python claude_vs_hiyoko.py --model claude-haiku-5-5 --games 10
  python claude_vs_hiyoko.py --model claude-sonnet-5-5 --games 10 --free

  --free: 合法手の enum で縛らず、自由な座標文字列で答えさせる (反則手の率を測る)

結果は logs/claude_vs_hiyoko-<日時>.jsonl に 1 局 1 行で追記する。
"""

import argparse
import json
import random
import sys
import time
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from reversi_rules import (
    BLACK, WHITE, EMPTY,
    init_board, opponent, legal_moves, apply_move, fmt_coord, parse_coord,
)

MAX_TOKENS = 16000
REQUEST_TIMEOUT_SEC = 60
SYMBOLS = {BLACK: "X", WHITE: "O", EMPTY: "."}

SYSTEM_PROMPT = (
    "You are playing Reversi (Othello) on an 8x8 board. "
    "Columns are a-h from left to right, rows are 1-8 from top to bottom. "
    "Choose the strongest move from the legal moves given. "
    "Think about corners, edges, mobility and stability."
)


@dataclass
class MoveStats:
    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    seconds: float = 0.0
    illegal: int = 0
    fallbacks: int = 0
    errors: list = field(default_factory=list)


def board_to_text(board):
    header = "  a b c d e f g h"
    rows = [f"{r + 1} " + " ".join(SYMBOLS[board[r][c]] for c in range(8)) for r in range(8)]
    return "\n".join([header, *rows])


def build_prompt(board, color, moves):
    me = SYMBOLS[color]
    legal = ", ".join(fmt_coord(r, c) for r, c in moves)
    return (
        f"Board (X = black, O = white, . = empty):\n{board_to_text(board)}\n\n"
        f"You play {me}. Legal moves: {legal}\n"
        'Reply with JSON: {"move": "<coordinate>"}'
    )


def move_schema(moves, free):
    move_prop = {"type": "string"}
    if not free:
        move_prop["enum"] = [fmt_coord(r, c) for r, c in moves]
    return {
        "type": "object",
        "properties": {"move": move_prop},
        "required": ["move"],
        "additionalProperties": False,
    }


def hiyoko_move(board, color):
    moves = legal_moves(board, color)
    return moves[0] if moves else None


def random_move(board, color, stats, rng):
    moves = legal_moves(board, color)
    stats.calls += 1
    return rng.choice(moves)


def claude_move(client, model, effort, free, board, color, stats):
    """Claude に手を聞く。反則・失敗時はひよこの手で代わりに打ち、stats に記録する。"""
    import anthropic

    moves = legal_moves(board, color)
    started = time.monotonic()
    try:
        response = client.messages.create(
            model=model,
            max_tokens=MAX_TOKENS,
            system=SYSTEM_PROMPT,
            messages=[{"role": "user", "content": build_prompt(board, color, moves)}],
            output_config={
                "effort": effort,
                "format": {"type": "json_schema", "schema": move_schema(moves, free)},
            },
        )
    except (anthropic.BadRequestError, anthropic.AuthenticationError,
            anthropic.PermissionDeniedError, anthropic.NotFoundError):
        raise  # 残高不足・認証・モデル名の誤りは、続けても直らないので実験を止める
    except (anthropic.RateLimitError, anthropic.APIStatusError, anthropic.APIConnectionError) as e:
        return _fallback(board, color, stats, f"api: {type(e).__name__}: {e}")
    finally:
        stats.seconds += time.monotonic() - started

    stats.calls += 1
    stats.input_tokens += response.usage.input_tokens
    stats.output_tokens += response.usage.output_tokens

    if response.stop_reason != "end_turn":
        return _fallback(board, color, stats, f"stop_reason: {response.stop_reason}")

    text = next((b.text for b in response.content if b.type == "text"), "")
    try:
        move = parse_coord(json.loads(text)["move"].strip())
    except (ValueError, KeyError, IndexError, TypeError) as e:
        stats.illegal += 1
        return _fallback(board, color, stats, f"parse: {text!r} ({e})")

    if move not in moves:
        stats.illegal += 1
        return _fallback(board, color, stats, f"illegal: {fmt_coord(*move)}")
    return move


def _fallback(board, color, stats, reason):
    stats.fallbacks += 1
    stats.errors.append(reason)
    return hiyoko_move(board, color)


def count_stones(board):
    flat = [v for row in board for v in row]
    return flat.count(BLACK), flat.count(WHITE)


def play_game(claude_color, choose_claude):
    """1 局打つ。盤面は手番ごとに複製して更新する。終局時の (黒石, 白石, 手数) を返す。"""
    board = init_board()
    color = BLACK
    plies = 0
    passes_in_row = 0
    while passes_in_row < 2:
        if not legal_moves(board, color):
            passes_in_row += 1
            color = opponent(color)
            continue
        passes_in_row = 0
        move = choose_claude(board, color) if color == claude_color else hiyoko_move(board, color)
        next_board = deepcopy(board)
        apply_move(next_board, move[0], move[1], color)
        board = next_board
        plies += 1
        color = opponent(color)
    black, white = count_stones(board)
    return black, white, plies


def make_backend(args):
    """全局で共有する乱数 (dry-run) か API クライアントを 1 回だけ作る。"""
    if args.dry_run:
        return random.Random(args.seed)

    import anthropic

    return anthropic.Anthropic(timeout=REQUEST_TIMEOUT_SEC)


def make_chooser(args, backend, stats):
    if args.dry_run:
        return lambda board, color: random_move(board, color, stats, backend)
    client = backend
    return lambda board, color: claude_move(
        client, args.model, args.effort, args.free, board, color, stats
    )


def run(args):
    log_dir = Path(__file__).parent / "logs"
    log_dir.mkdir(exist_ok=True)
    log_path = log_dir / f"claude_vs_hiyoko-{datetime.now():%Y%m%d-%H%M%S}.jsonl"
    player = "random(dry-run)" if args.dry_run else args.model

    backend = make_backend(args)
    totals = {"win": 0, "lose": 0, "draw": 0, "diff": 0}
    for i in range(args.games):
        claude_color = BLACK if i % 2 == 0 else WHITE
        stats = MoveStats()
        black, white, plies = play_game(claude_color, make_chooser(args, backend, stats))
        mine, theirs = (black, white) if claude_color == BLACK else (white, black)
        result = "win" if mine > theirs else "lose" if mine < theirs else "draw"
        totals[result] += 1
        totals["diff"] += mine - theirs

        record = {
            "game": i + 1, "player": player, "effort": args.effort, "free": args.free,
            "claude_color": "black" if claude_color == BLACK else "white",
            "result": result, "claude_stones": mine, "hiyoko_stones": theirs, "plies": plies,
            "calls": stats.calls, "input_tokens": stats.input_tokens,
            "output_tokens": stats.output_tokens, "seconds": round(stats.seconds, 1),
            "illegal": stats.illegal, "fallbacks": stats.fallbacks, "errors": stats.errors,
        }
        with log_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
        print(f"game {i + 1:2d} ({record['claude_color']:5s}): {result:4s} "
              f"{mine:2d}-{theirs:2d}  calls={stats.calls} out_tok={stats.output_tokens} "
              f"illegal={stats.illegal} fallbacks={stats.fallbacks}")

    n = args.games
    print(f"\n{player}: {totals['win']}勝 {totals['lose']}敗 {totals['draw']}分  "
          f"平均石差 {totals['diff'] / n:+.1f}  log={log_path}")


def parse_args(argv):
    p = argparse.ArgumentParser(description="Claude vs ひよこ のリバーシ対局実験")
    p.add_argument("--model", default="claude-haiku-5-5")
    p.add_argument("--effort", default="medium", choices=["low", "medium", "high", "xhigh", "max"])
    p.add_argument("--games", type=int, default=10)
    p.add_argument("--free", action="store_true", help="合法手の enum で縛らない")
    p.add_argument("--dry-run", action="store_true", help="API を呼ばずランダムな合法手で打つ")
    p.add_argument("--seed", type=int, default=1)
    args = p.parse_args(argv)
    if args.games < 1:
        p.error("--games は 1 以上")
    return args


def main():
    args = parse_args(sys.argv[1:])
    try:
        run(args)
    except Exception as e:  # SDK の致命的エラーは種類と内容だけ表示して終了コード 1
        if type(e).__module__.startswith("anthropic"):
            print(f"中止: {type(e).__name__}: {e}", file=sys.stderr)
            sys.exit(1)
        raise


if __name__ == "__main__":
    main()
