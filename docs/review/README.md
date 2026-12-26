# Review guidelines

変更をレビューする人 (人間・AI) 向け。

[Contribution guide](../../CONTRIBUTING.md)

Misskey のレビュー観点はこのディレクトリに書きます。人間のレビュアーも、AI レビュアー (Claude Code / Codex / CodeRabbit) も、ここを参照します。

## ファイルと適用範囲

| ファイル | 適用範囲 | 主な内容 |
| --- | --- | --- |
| [general.md](general.md) | すべての変更 | Security / Performance / Testing、静的解析で検出できる問題の扱い、命名・実装方針 |
| [pull-request.md](pull-request.md) | PR 全体 (タイトル・説明文・変更範囲) | Scope、スコープ外の変更の扱い、PR の作り方 |
| [frontend.md](frontend.md) | `packages/frontend/**`、`packages/frontend-embed/**`、`packages/frontend-shared/**`、`packages/i18n/**`、`locales/**` | 命名、`<script>`、i18n、スタイル、`os.*`、a11y、Storybook、アイコン |
| [backend.md](backend.md) | `packages/backend/**` | API エンドポイント、Nest DI、ActivityPub、テスト |
| [database.md](database.md) | migration、entity、SQL / TypeORM を書く箇所 | entity、クエリ、スキーマ変更、migration の書き方と `down()` |

`packages/backend-next/**` と `packages/backend-upstream/**` には共通観点に加え、[新バックエンド](../../packages/backend-next/AGENTS.md) と [本家定義の同期](../../packages/backend-upstream/AGENTS.md) の該当ガイドを適用します。旧 backend 専用の NestJS・migration 生成手順は適用しません。同期管理対象に差分があれば、同期元と生成手順を確認します。

- **[Major]** `packages/backend-next/layer-rules/exceptions.json`（層の検査の、例外の一覧）に、行や件数を足していないか（新しい違反が、検査を通ってしまう）。足してよいのは、検査を入れる PR が、すでにある違反を登録するときと、ファイルの移動・分割・統合に伴い、違反の合計を増やさずに付け替えるときだけ。 → [検査に足す決まりと、消す例外](../backend-next/layer-rules/worktable/checks.md)

変更領域に対応するファイルと `general.md` を読んでください。PR 全体をレビューするときは `pull-request.md` も読んでください (差分だけを見るレビューでは、PR のタイトルや説明文が前提の項目は適用できません)。

## 項目の書式

各項目は次の形式です。

```
- **[重大度]** 確認すること (破ると何が起きるか)。 → [規約文書](リンク)
```

- 各項目には、レビューで確認することを本文だけで判断できるように書いています。規約文書 (`docs/contributing/`、`locales/README.md`、CONTRIBUTING.md) に理由や手順の詳細がある項目は、末尾にリンクを付けています。リンクのない項目は、レビューで確認する観点としてここにだけ書いているものです
- 重大度の基準:
  - `[Critical]`: 見落とすと本番障害・データ損失・セキュリティ問題・翻訳資産の喪失につながる (CI が検出して止める問題は、[general.md](general.md) の「静的解析で検出できる問題」と同じく軽く扱う)
  - `[Major]`: 直すべき規約違反 (動作はするが、規約や設計に反する)
  - `[Minor]`: 推奨・体裁
- 1 つの変更に複数の項目が当たる場合は、最も高い重大度に従います
- 各節の「**指摘しないこと:**」は、誤検知を避けるための注記です (重大度はありません)

## このディレクトリと規約文書の分担

- このディレクトリで決めるのは「レビューで何を確認するか (観点の選定と重大度)」です
- 規約の内容そのもの (なぜそうするか・どう書くか) は、リンク先の規約文書で決めます。規約文書を変えたら、対応する項目も合わせて直してください
- AI エージェント向けの決まり ([AGENTS.md](../../AGENTS.md)) はここに再掲していません

## ここに書かないもの

- AI レビュアーの振る舞い (出力形式、口調、差分の取り方) は各ツールの設定 (`.claude/agents/`、`.coderabbit.yaml`) に書きます。ただし、指摘の強さや範囲に関わる方針 (静的解析で検出できる問題の扱い、スコープ外の変更の扱いなど) は、人間と AI に共通する観点としてここに置きます
- 人間のレビュアーの心構え (良い点にも触れる、推薦記事など) は [Maintainer guide](../contributing/maintainer-guide.md) にあります

## ファイルを増やす基準

ある領域の観点が溜まり、別の専門知識が要ると分かった時点で、その領域を別のファイルに分けてください (例: ActivityPub は現在 `backend.md` の節)。
