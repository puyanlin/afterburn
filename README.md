# afterburn

**Plan limit used up? Type `afterburn` and carry on, on the API credits your plan already includes.**

[繁體中文](#繁體中文)

Claude Max, Ultra and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers). They cover the Claude Agent SDK but not Claude Code, and they expire every month. afterburn is a small terminal agent on the official [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) that spends them on the work you were already doing.

![afterburn picks up a conversation the plan limit stopped, runs gh, and shows what was burned and what is left](docs/chat.png)

- **Nothing to explain twice.** It opens a copy of this folder's latest Claude Code conversation, with your `CLAUDE.md`, memory, skills, MCP servers, hooks and permission mode. When your plan resets, `claude --resume` takes you back with everything that was done.
- **Burned and left, always on screen.** Per reply, this run, today, and what remains.
- **It cannot spend the wrong money.** Before the first message it checks that your key is the one in use, and stops if not. Opening a conversation costs nothing.
- **It stops in time.** It keeps a reserve for your other apps on the same credits: $10 unless you say otherwise (`afterburn reserve 20`, or `0` for none).
- **Many sessions at once.** Every conversation the limit stops is queued. Each window takes a different one, and all windows count against the same balance.
- **PR reviews keep going.** Automatic reviews on a plan token stop with the plan. `afterburn review` stands in for them.

![afterburn editing this README to add this picture](docs/self.png)

*afterburn adding this very picture to its own README.*

## Install

Node.js 22 or newer. Tested on macOS; on Linux, put the key in `AFTERBURN_API_KEY`.

```bash
npm install -g github:puyanlin/afterburn
afterburn setup
```

`setup` asks for an API key from the Console organization that receives your credits, checks it (free), and keeps it in the macOS keychain. It also adds a `StopFailure` hook to Claude's settings, so you get a notification when the plan limit hits; a copy of the old settings is kept beside it. `--no-hook` skips that. `afterburn uninstall` removes both.

> Once included credits are gone, requests use credits you **purchased**, if there are any. For a hard limit, create the key in its own workspace with a [spend limit](https://platform.claude.com/docs/en/manage-claude/workspaces#setting-workspace-limits).

## Use

| | |
|---|---|
| `afterburn` | pick up this folder's latest conversation |
| `afterburn "do this"` | same, and start right away |
| `afterburn new` | a fresh conversation |
| `afterburn next` | the next conversation the limit stopped, in any folder |
| `afterburn list`, `--resume ID` | pick another one |
| `afterburn review` | stand in for failed automatic PR reviews |
| `afterburn cost` | burned and left |
| `afterburn reserve 20` | stop with this much left; `/reserve 20` inside |
| `--model`, `--effort`, `--mode`, `--all` | override your settings; `--all` spends the reserve too |

Inside: Esc stops the work, Shift+Tab changes the permission mode, `/help` lists the rest.

## Several sessions

When the limit hits, every open conversation stops. The hook notes each one, and afterburn tells you how many are still waiting: open a tab per conversation and run `afterburn next`. A conversation goes to one window only, and goes back in the queue if you close it unused. Conversations that carried on by themselves drop out.

A higher reserve applies to open windows from their next message; a lower one when you reopen them. Windows see each other's finished turns, so together they can pass the reserve by what is still in progress. (Without the hook there is no queue; `afterburn` still picks up the latest conversation.)

![afterburn lists the other stopped conversations and a pull request whose automatic review failed](docs/sessions.png)

## Pull request reviews

`afterburn review` needs the [GitHub CLI](https://cli.github.com). It finds your own open PRs where a check with "review" in its name failed on the latest commit, asks once, then reviews each and leaves one comment.

- `afterburn review URL` or a number: that PR, failed check or not.
- `--watch`: look again every 5 minutes and review without asking. `--yes`: do not ask. `--dry-run`: print, do not post.
- It is deliberately plain: one comment, no inline notes, and it does not turn the failed check green.
- It only reads. The PR is checked out into a temporary folder, the model gets Read, Grep and Glob inside that folder, and nothing from the PR is run.
- Defaults: Sonnet, medium effort, at most $2 per PR. Change with `--model`, `--effort`, or `reviewModel`, `reviewEffort`, `reviewMaxUsd` in the config file.

![afterburn review asks once, reviews the pull request and leaves a comment](docs/review.png)

## How "left" works

Anthropic has no API that reports the remaining balance, so afterburn takes a reading and subtracts what it spent since. Costs are the SDK's estimates, not your bill. Two ways to give it a reading:

- `afterburn balance 82.50`, copied from the Console's [Billing](https://platform.claude.com/spending/billing) page.
- `afterburn setup --balance-file PATH`, a JSON file that something of yours keeps up to date:

  ```json
  { "read_at": "2026-01-01T09:00:00Z", "remaining_usd": 82.5, "granted_usd": 100, "expires_at": "2026-01-24T00:00:00Z" }
  ```

Spending by other apps in the organization shows up at the next reading. Without a reading there is no reserve to keep: afterburn says "unknown" and does not cap itself.

Settings and the spending log are in `~/.config/afterburn`. Nothing is sent anywhere except to the Claude API.

## Development

`npm test` runs everything against a fake API in a pseudo-terminal, so it costs nothing (needs Python 3).

Except `self.png`, the pictures are the real program on made-up projects: `node docs/screenshots.mjs` makes them again (macOS with Google Chrome).

MIT. Independent project, not affiliated with Anthropic. Powered by Claude.

---

## 繁體中文

**用量用完了？打 `afterburn`，用方案送的 API 額度接著做。**

Claude Max、Ultra、Team 每月送的 API credit 不能用在 Claude Code，但可以用在 Agent SDK，沒用完也不累積。afterburn 是建在官方 Agent SDK 上的小型終端機 agent，讓這筆額度接手你做到一半的事。

![afterburn 接續被用量卡住的對話，用 gh 做事，並顯示燒多少、剩多少](docs/chat-zh.png)

- **不用重講一遍**：自動接續這個資料夾最近的對話，`CLAUDE.md`、記憶、skill、MCP、hook、權限模式都沿用。用量恢復後，用 `claude --resume` 接回去。
- **燒多少、剩多少一直在畫面上**：每次回覆、本次、今天、剩餘。
- **不會花錯錢**：送出第一句話前先確認用的是你的 key，不對就停。打開對話不花錢。
- **會停手**：預設留 $10 給同一筆額度上的其他程式，用 `afterburn reserve 20` 改，`0` 就是用到完。對話中也能打 `/reserve 20`：調高馬上生效，調低要重開才生效。
- **多個 session**：被用量卡住的對話會排隊，每開一個分頁打 `afterburn next` 就接下一個，不會重複；所有視窗一起算額度。
- **PR 審查不停擺**：`afterburn review` 找出自動審查失敗的 PR，用唯讀的陽春版補審，再用 `gh` 留一則留言。加 `--watch` 會每 5 分鐘自動看一次。

![afterburn 正在編輯這份 README，加入這張圖](docs/self.png)

*afterburn 正在把這張圖加進自己的 README。*

其他也停下來的對話和 PR，打開時會列出來：

![列出其他停下來的對話，以及自動審查沒跑成的 PR](docs/sessions-zh.png)

補審會先問一次，再到 PR 留言：

![afterburn review 補審並留言](docs/review-zh.png)

```bash
npm install -g github:puyanlin/afterburn
afterburn setup
```

官方沒有查餘額的 API，所以「剩多少」＝最近一次讀到的餘額，減掉 afterburn 之後花的。用 `afterburn balance 82.50` 手動校正，或用 `--balance-file` 指定一個會自動更新的 JSON 檔。沒有讀數時會顯示「不明」，也不會自動停手；要硬上限，請把 key 建在獨立的 workspace 並設花費上限。
