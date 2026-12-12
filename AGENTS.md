# Misskey – AI Agent Guide

AI コーディングエージェント (Claude Code / Codex / Copilot など) の作業手順。
人間の contributor 向けの規約は [CONTRIBUTING.md](CONTRIBUTING.md) と [docs/contributing/](docs/contributing/)、レビュー観点は [docs/review/](docs/review/README.md) にある。

## ディレクトリ別の指示

次のパスのファイルを追加・編集・削除する前に、矢印の右に書いたファイルを開いて、その指示に従う。パスはリポジトリルートからの相対パス。複数の領域を変えるときは、該当するものをすべて読む。

- `packages/backend/**` → `packages/backend/AGENTS.md`
- `packages/frontend/**`、`packages/frontend-embed/**`、`packages/frontend-shared/**` → `packages/frontend/AGENTS.md`
- `locales/**` → `locales/AGENTS.md`
- `packages/backend-next/**` と `packages/backend-upstream/**` は調査前に次のガイドを読む。

## 新バックエンドを扱うとき

このリポジトリでは、旧 `packages/backend` を本家追従・互換性確認の参照実装として維持し、新バックエンドを別パッケージで実装する。既存fork固有機能は移植対象にしない。

| 対象 | 作業前に読む運用ルール |
| --- | --- |
| 新しい業務処理・HTTP・ワーカー・永続化アダプタ | [packages/backend-next/AGENTS.md](packages/backend-next/AGENTS.md) |
| 本家Entity・migrationの複製、同期スクリプト、公開入口 | [packages/backend-upstream/AGENTS.md](packages/backend-upstream/AGENTS.md) |

- 新パッケージを調査・変更する前に、対象の運用ルールを読む。複製対象・依存関係を変更する場合は両方を読む。
- 最初に [目的と初期完成条件](docs/backend-next/GOALS.md) と [全体計画](docs/backend-next/ROADMAP.md) を読む。詳細設計だけで初期範囲を拡張しない。2026-11-02の方針整理により、独自の耐障害・容量契約は初期必須か再評価する。
- 実装計画の入口は [全体Issue #114](https://github.com/tiramiss-community/tiramiss/issues/114)。対象Issueだけでなく、親Issueの対応順・先行依存と関連する設計書を確認する。
- `backend-upstream` の `src/`・`migration/`・`exports/`・`.managed-files.json` を手編集しない。本家との差分の移植と、定義の機械的な同期を混同しない。
- 旧 `backend` 向けコマンドを新パッケージの検証の代用にしない。新パッケージには個別のビルド・テスト・migration検査があり、対象のガイドに従う。ルートの共通チェックも維持する。
- 本家の変更を移植するときは [移植手順](.claude/skills/porting-upstream-changes/SKILL.md) に従い、同期と動作検証の結果を分けて記録する。

## レビュー体制

- レビューをするときは `docs/review/README.md` から該当ファイルを読んで適用する。
- [並列開発](.agents/skills/parallel-pr-delivery/SKILL.md) では下記の必須レビュー条件にかかわらず、実装担当者から独立したレビューを行う。

## このリポジトリ固有の決まり

- 翻訳 YAML を手で編集するのは `locales/ja-JP.yml` だけ。他の言語ファイルは Crowdin から同期され、手で直しても次の同期で消える。
- `develop` / `master` にマージ済みの migration (`packages/backend/migration/`) は変更しない。適用済みの環境では再実行されず、スキーマがずれる。変更が要るときは新しい migration を足す。
- `main` / `develop` / `master` へ force push しない (`--force-with-lease` も含む)。
- `git commit --no-verify` で hook を回避しない。push・マージ済みの commit を amend しない。他人のブランチを `git reset --hard` / `git branch -D` で破壊しない。無断で `git config` を変更しない。
- `.config/` の実設定、`.env`、token、秘密鍵を commit しない。
- 新規ソースファイルの SPDX ヘッダーは `node scripts/check-shipping.mjs` が補うので、手で書かなくてよい。`packages/misskey-js` は MIT なので対象外。
- `CHANGELOG.md` は頼まれたときだけ編集する。文言は人間が決めるので、ユーザーに影響する変更では引き継ぎに候補を 1 行添える。
- 脆弱性は通常の Issue / PR に書かず、AI から送信しない。[SECURITY.md](SECURITY.md) の対象なら人間に非公開フォームを案内する。fork 固有の問題はユーザーに非公開で伝える。
- PR の merge / close、GitHub などへの投稿、作業ブランチへの force push は、頼まれたときだけ行う。
- Issue / PR を起票する前に `.claude/skills/creating-issues-and-prs/SKILL.md` を読む。

## 共通チェック

変更を返す前と commit・PR 作成の前に実行する。

1. `node scripts/check-shipping.mjs` を 1 回実行する。変更ファイルの ESLint (対象パッケージのみ)、SPDX、翻訳 YAML を検査し、SPDX ヘッダーの欠落は自動で補う。補われたファイルは差分を確かめてから stage する。PASS の項目を手で確認し直さない。統合先が `develop` / `master` 以外のときは `--base <ref>` を付ける。
2. 型に関わる変更では `pnpm --filter <package> typecheck` を、挙動を変えたときは最も近いテストを実行する。backend のテストの前提は `docs/contributing/testing.md` にある。旧 backend のテストでは専用の DB・Redis と空きポートを確認する。新パッケージは各ガイドの検証も行う。
3. API の認証・権限や公開契約を変えたとき、既存の行があるテーブルを変える migration を足したとき、既存の翻訳キーを変えたときは、`misskey-reviewer` (`.claude/agents/misskey-reviewer.md`) を実行する。subagent が使えない環境では `docs/review/` の該当ファイルを自分で当てはめる。
4. 個別ガイドで指定された検証を除き、package / repo 全体の lint・build・広域テストは、頼まれたときか切り分けに必要なときだけ実行する。今回の変更と無関係な既存の失敗は直さない。
5. 実行した検証を PASS / FAIL / BASELINE (既存の失敗) / SKIPPED / ERROR (検査不能) で列挙して返す。
