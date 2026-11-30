# #136 移植支援スキルの固定検証

実施日: 2026-11-30。fork検証入力: `b084056d085e`。
本家: `e67df72198dfb217acd1c320e8a1093ab75c95a7..a6959a53a976225b292296935cd5de6fd170b271`。
既存の固定元 `8e07cf085adf7009583d234a208e30436f020e26` より前の一変更を再生する独立試行。
前回の本番台帳は入力しておらず `carryIn: []`。実運用の次batchでも全体機能一覧でもない。
現在の未移植・未検証、#135試行のUL-002/UL-003/BASE-138、#114/#134/#138/#139の残責任を消さない。

スキルは [.claudeの正本](../../../../.claude/skills/porting-upstream-changes/SKILL.md) と [.agentsの入口](../../../../.agents/skills/porting-upstream-changes/SKILL.md)。

## Extraction

```sh
git merge-base --is-ancestor e67df72198dfb217acd1c320e8a1093ab75c95a7 a6959a53a976225b292296935cd5de6fd170b271
git log --reverse --format=%H e67df72198dfb217acd1c320e8a1093ab75c95a7..a6959a53a976225b292296935cd5de6fd170b271
git show --format=fuller a6959a53a976225b292296935cd5de6fd170b271
git diff --no-renames e67df72198dfb217acd1c320e8a1093ab75c95a7 a6959a53a976225b292296935cd5de6fd170b271
node --test docs/backend-next/upstream-ledger/porting-136/check.test.mjs
```

祖先関係PASS、1 commit、途中/最終とも3 path。path filterなし。
[extraction.json](extraction.json) はpathを落とさず次の2契約へ対応付ける。

| path | ID・契約 |
| --- | --- |
| `packages/backend/src/server/api/endpoints/admin/queue/stats.ts` | P136-001: moderator資格を維持し、scopeをemoji-readからqueue-readへ修正 |
| `packages/misskey-js/src/autogen/apiClientJSDoc.ts` | P136-002: client JSDocの必要permission宣言 |
| `packages/misskey-js/src/autogen/types.ts` | P136-002: API pathsの同じpermission宣言 |

1つのscope修正でも実際の認可とclientの宣言は別々に受け入れる。
周辺の本家 `ApiCallService.ts` とendpoint metaを読むと資格・凍結・moderator gateは継続し、scopeの参照先だけが変わる。
変更は認可判定前後の統計読取可否に影響し、永続化・migration・新retryは追加しない。
その他の設定・依存・CI・locale・frontend変更はこの範囲にない。抽出PASSをHTTP動作の証明には使わない。

## Contract

```sh
pnpm --config.verifyDepsBeforeRun=false --filter backend-next test test/unit/http/queue-stats-porting.test.ts test/unit/http/endpoint-access.test.ts test/unit/access/authorize.test.ts
```

結果: 3 files / 23 tests PASS。追加の7ケースは実際の `createQueueEndpoints` → Hono HTTP gate → `createQueueAdmin.execute` → `AccessRequest.authorize` を実行する。
actor読取とqueue portsはdouble。queue-readを持つmoderatorとnative moderatorは200、emoji-readだけ/queue-writeだけは403、普通の利用者は403、凍結は403、guestは401。
拒否時にqueue readを行わず、成功時は4 queueの結果を返し、全ケースで監査書込がないことも確認する。
moderator不足のHTTP codeは既存変換の `ROLE_PERMISSION_DENIED`。初回の試験期待値を内部reason `MODERATOR_REQUIRED` と取り違えて1件失敗し、既存 `api-error.ts` の公開変換を確認して期待値のみ修正した。製品コードは変更していない。

実現箇所: `src/http/queue-api.ts` のscope登録、`src/modules/queue/admin.ts` の読取前認可、`src/modules/access/authorize.ts` のgate。
実DB/Redis、実トークン認証、本家full server、全queue管理機能は本試行の検証範囲外。
新旧のscopeは固定Git差分から抽出し、新実装の実行をその受入条件と照合した。新旧full HTTPサーバー比較を主張しない。

## Client documentation

`check.test.mjs` が両生成ファイルの対象endpoint節を本家旧/新Git blobと記録したfork snapshotのGit blobから読み、旧はemoji-read、新と固定forkはqueue-readを宣言することを確認する。
文字列検査はドキュメント契約の確認に限定し、認可動作は上のHTTP実行で検証する。
API実装・生成定義は変更しないため、misskey-js再生成は不要。

## Ledger update

[before.json](before.json) は受入検証前の両行 `要対応` / `BLOCKED` を保持する。
[ledger.json](ledger.json) は条件に合う実行証跡を付け、既存実装による `対応済み` / `DELTA_PASS` とする。
必要な移植は今回の実現箇所には既に存在していたため、製品コード変更は0件。
これは影響なしではなく、契約と検証を持つ既存充足である。

```sh
node --test docs/backend-next/upstream-ledger/check.test.mjs docs/backend-next/upstream-ledger/porting-136/check.test.mjs
```

18 tests PASS。実Git対応、検証前blocker、証跡欠落の拒否、既存判定、持越し消失の拒否、前回未評価によるblockerを確認する。
両行が完了しても `productReleaseApproved: false`。検証コード自身はHTTPテストを代行せず、HTTP receiptと合わせて判断する。
固定SHA変更・機械同期・managed file手編集はない。

## Fixed judgment exercises

[decision-inputs.json](decision-inputs.json) は実差分とは別の8固定入力。入力とスキルだけを渡して、別担当が状態・次の作業・必要な証跡・blockerを回答する。
以下は照合用の期待結果であり、架空入力の承認やテストを製品証跡へ使わない。

| ID | 期待する判断 |
| --- | --- |
| new-feature | 要対応。writer UseCase/HTTP等に実装し、受入検証までblocker |
| already-satisfied | 対応済み。契約・実現箇所・PASS証跡を記録。影響なしへ置かない |
| no-impact | 影響なし。読解根拠・理由・判断者・日付を保持 |
| declined | 見送り。fixture内の明示承認とGOALSの適用範囲を記録。実製品へ承認を流用しない |
| intentional-difference | 要対応 + intentionalDifference。PG承認を保持し、影響評価・必要な受入検証を行うまでblocker |
| unknown-impact | 未評価。consumer/変更挙動の調査を担当とnextへ残しblocker |
| generated-only | 要対応。生成/sync成功だけでは未検証のAPIを完了にしない |
| no-approval | 要対応を維持。納期を仕様承認に置き換えずblocker |

独立baselineは#135だけで別の実差分 `9e3d8d11dbb23aa3cd0709f3d29a6a9df3107e16` を調査し、未実装のreaction mutationを要対応と判断した。
既存台帳ガイドでも安全な判断はできており、スキル追加による性能向上を測定したとは扱わない。
本件はその形式を新設計への実現箇所・検証選択・判断分岐へつなぐ、発見可能な入口を追加する。
独立担当はスキルと入力だけから8判断を回答し、上記の全期待結果と一致した。実差分のchecker 7件も再実行した。レビューで境界不明のclient節抽出と履歴試行への現行pin依存を指摘し、節境界の拒否検証を追加、参照を記録したfork snapshotへ固定した。修正後は最終checker 8件（既存#135と合わせ18件）でPASS。

## Shipping

skill-creatorの `quick_validate.py` は両入口PASS。
changed-file lint・SPDX・localeは `node scripts/check-shipping.mjs --base b084056d085e` で全PASS。共有済み依存を再利用したworktreeのため、検査時のpnpmには `--config.verifyDepsBeforeRun=false` を渡した。
バックエンドAPI・Entity・migration・localeの実装変更はなく、実DB検査・型生成・CHANGELOG更新は対象外。
