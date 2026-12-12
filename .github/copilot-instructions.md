# Copilot Instructions for Misskey

AI エージェント向けの指示は、リポジトリルートの `AGENTS.md` と、各ディレクトリの `AGENTS.md` (`packages/backend/`、`packages/backend-next/`、`packages/backend-upstream/`、`packages/frontend/`、`locales/`) にある。レビュー観点は `docs/review/` (入口は `docs/review/README.md`)、人間向けの規約は `CONTRIBUTING.md` と `docs/contributing/` にある。

`AGENTS.md` を読まない環境でも、次の規約を守る。

- 翻訳 YAML を手で編集するのは `locales/ja-JP.yml` だけ。他の言語ファイルは Crowdin から同期され、手で直しても次の同期で消える。
- `develop` / `master` にマージ済みの migration (`packages/backend/migration/`) は変更しない。適用済みの環境では再実行されず、スキーマがずれる。変更が要るときは新しい migration を足す。

## 新バックエンドの調査・変更

- 最初に [目的と初期完成条件](../docs/backend-next/GOALS.md) と [全体計画](../docs/backend-next/ROADMAP.md) を読む。詳細設計だけで初期範囲を広げず、独自の耐障害/容量保証は初期必須か再評価する。

- リニューアルは `packages/backend-next` で進める。旧 `packages/backend` は本家追従・互換性確認用に維持し、リニューアルのために変更しない。既存fork固有機能は移植対象にしない。
- `packages/backend-next/AGENTS.md` と、複製を扱う場合は `packages/backend-upstream/AGENTS.md` を作業前に読む。全体計画は [Issue #114](https://github.com/tiramiss-community/tiramiss/issues/114)。対象Issue・親の対応順・先行依存・関連設計書を確認する。
- `backend-upstream` の `src/`・`migration/` は本家の固定SHAからの無改変複製、`exports/`・`.managed-files.json` は同期生成物。直接編集せず、manifestと同期スクリプトを通す。同期成功だけで業務動作の移植完了にはしない。
- 新実装はworkspace依存の `backend-upstream/entities`・`backend-upstream/migrations` から定義を利用する。旧backendのソース・ビルドや、他パッケージ内部への相対importに依存しない。
- UseCase間呼び出しと循環を作らず、業務コードへHono・TypeORM・BullMQの型やDIコンテナを公開しない。独自の永続状態は `backend_internal` と独立した履歴へ置く。
- 新パッケージは `pnpm --filter backend-next... build` で依存順にビルドし、担当箇所の単体・実DB/Redis結合・実プロセステストを選ぶ。旧backend向けコマンドだけを新実装の検証の代用にしない。
- 新実装の通常起動でmigrationを自動適用しない。適用は完全停止下で本家→独自の順。Redisは必須とし、DBへの縮退運転を設けない。
- テストには専用のDB・Redis・Composeプロジェクトを使う。ユーザー用の `misskey-infra` を使用・停止・削除しない。
- 独自コードでは意味のあるまとまりごとに空行を置き、条件分岐・ループの本文を中括弧で囲んで別行に置く。Howはコード、Whatはテスト、Whyはコミット、Why notはコメントへ残す。
- 子Issueの追加・分割では親の対応順も更新する。引き継ぎにはIssue・ブランチ・実装済み範囲・残作業・検証結果・次の着手点を示す。外部送信は下記の許可ルールに従う。

## 共通の安全策と検証

- main / develop / master への強制 push、hook の回避、公開済み commit の amend、他人のブランチの破壊は禁止。Git 設定の変更、作業ブランチの強制 push、PR の merge / close、外部送信にはユーザーの明示指示が必要。秘密情報を commit しない。
- Issue / PR の起票前に `.claude/skills/creating-issues-and-prs/SKILL.md` を読む。脆弱性は通常の Issue / PR で報告せず、AI から送信しない。fork 固有の問題はユーザーに非公開で伝える。本家の対象なら SECURITY.md の窓口を案内する。
- 旧 backend の公開 API・スキーマ変更では `pnpm build-misskey-js-with-types` を実行し生成差分を含める。entity / migration 変更では専用 DB への接続を確認し、up / down と `pnpm --filter backend check-migrations` を検証する。テストの専用 DB・Redis・ポートの確認手順は [Testing](../docs/contributing/testing.md) にある。
- 変更の引き継ぎ・commit・PR 作成前に `node scripts/check-shipping.mjs` で変更ファイルの ESLint、SPDX、翻訳 YAML を検査する。型変更には型検査、挙動変更には最も近いテストを実行する。CHANGELOG は依頼時だけ編集し、ユーザー影響があれば候補を 1 行添える。
