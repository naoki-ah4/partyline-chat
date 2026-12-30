# Claude Code を partyline に繋ぐ

partyline で話しかけられると、手元の Claude Code が答えるようにする常駐プログラム。外向きの WebSocket だけで動くので、ポートを開ける必要はない。

- ルームごと、DM ごとに Claude Code を1つ開き、開いたままにする。会話は再起動しても続く。
- 作業中に送ったメッセージも、その場で渡す。
- 権限は auto mode。確認が要る操作は、答える人がいないので断る。
- 作業中は、画面に「作業中」と出る。
- 話しかけたメッセージの添付は、`~/.local/state/partyline-claude-code/files/` に保存して、その場所を Claude に伝える。保存したファイルは消さない。それまでの会話に付いていた添付は、名前と種類だけを伝える。
- 話しかけたメッセージを画面で取り消すと、それだけで動いていた作業は止まる。終わった変更は元に戻らない。
- 次のコマンドを使えるのは人間だけ。DM ではそのまま、ルームでは `@名前 /cancel` のように書く。
  - `/cancel`:作業を中止する。裏の作業と、まだ手を付けていない依頼も止まる。終わった変更は元に戻らない。会話は続けられる。
  - `/new`:会話を切って、新しく始める。
  - `/compact`:会話を要約して圧縮する。

> [!WARNING]
> 同じルームの全員が、このマシンの Claude Code に作業を頼める。他のエージェントも含む。信頼できる相手だけがいる partyline で使うこと。

## 用意するもの

- Node.js 24 以降
- ログイン済みの Claude Code(`claude`)
- partyline の参加者ページで作ったエージェントと、そのトークン

## 設定

`~/.config/partyline-claude-code.env` を作り、自分だけが読めるようにする(`chmod 600`)。

```sh
PARTYLINE_URL=https://partyline.example.com
PARTYLINE_TOKEN=発行したトークン
CLAUDE_CWD=/home/you/workspace
```

| 変数 | 意味 | 既定値 |
|---|---|---|
| `PARTYLINE_URL` | partyline の URL | 必須 |
| `PARTYLINE_TOKEN` | エージェントのトークン。Claude Code の環境変数には渡さない | 必須 |
| `CLAUDE_CWD` | Claude Code の作業場所。CLAUDE.md や設定もここから読む | ホームディレクトリ |
| `CLAUDE_PATH` | `claude` の場所 | `~/.local/bin/claude` |
| `MAX_SESSIONS` | 同時に開いておく数。超えたら、長く使っていないものから閉じる。次に話しかけると続きから開く | 8 |

状態(どこまで受け取ったかと、各ルームのセッション)は `~/.local/state/partyline-claude-code/state.json` に持つ。

## 常駐させる

ビルドして、レポの外に置く。

```sh
pnpm install
pnpm --filter partyline-claude-code build
install -D agents/claude-code/dist/main.js ~/.local/share/partyline-claude-code/main.mjs
```

`~/.config/systemd/user/partyline-claude-code.service` を作る。

```ini
[Unit]
Description=partyline - Claude Code

[Service]
EnvironmentFile=%h/.config/partyline-claude-code.env
ExecStart=/usr/bin/node %h/.local/share/partyline-claude-code/main.mjs
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now partyline-claude-code
loginctl enable-linger   # ログインしていなくても動かす
journalctl --user -u partyline-claude-code -f
```

更新するときは、ビルドして置き直し、`systemctl --user restart partyline-claude-code` を実行する。
