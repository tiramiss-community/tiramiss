# CAPTCHA の有限比較 #392

親 [#179](https://github.com/tiramiss-community/tiramiss/issues/179) の先行比較。固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `CaptchaService`・`SigninApiService`・`SignupApiService` と、`ApiServerService` の signin・signup のルート登録文を Git object から読み出して実行する。`corpus.json` の71入力に対し、`observations.json` に同じ ID の結果・外向き要求・呼び出し順を記録する。入力、probe、本家ソースの SHA-256 と依存のバージョンも記録する。

| 比較範囲 | 観測 |
| --- | --- |
| provider要求 | hCaptcha・reCAPTCHA・Turnstile は `secret` / `response` のフォーム POST。mCaptcha は設定URLのルートを基準に `/api/v1/pow/siteverify` に `key` / `secret` / `token` を JSON で POST。test captcha は HTTP を使わない。 |
| token・障害 | `undefined` / `null` は要求前に拒否し、空文字列は外部 provider に送る。HTTPエラー、接続切断、不正JSON、providerの否認を記録する。フォームを使う3 provider は HTTP 2xx と `success === true` を要件とする。mCaptcha は HTTP 200 と truthy な `valid` を要件とし、接続・JSON例外をそのまま上げる。 |
| 認証入口 | signin・signup は有効な provider を hCaptcha → mCaptcha → reCAPTCHA → Turnstile → test captcha の順に検証する。最初の失敗は HTTP 400 になり、後続 provider、signin 成立または signup の委譲先に進まない。signin の CAPTCHA 失敗では失敗履歴を追加せず、CAPTCHA を通過したパスワード不一致では履歴を追加して HTTP 403 を返す。 |
| 認証の分岐 | `NODE_ENV=test` では両入口の CAPTCHA を省く。signin はパスワード未提示時に段階を返し、2FA 有効時のパスワード提示は CAPTCHA を行わず次の認証段階に進む。外部 provider の必要設定が不足すると、その provider の呼び出しを省く。 |
| CAPTCHA 設定 | `get()` は同じ provider 順の最初の有効設定を返す。`save('turnstile', …)` は検証成功後に `enableTurnstile` を有効にし、他の有効フラグを落とす。省略された site key は更新項目に含まれず、検証に失敗した場合は更新しない。`save('none')` は全フラグを落とす。 |

probe は固定ソースを TypeScript でトランスパイルし、Nest の DI デコレータをスタブ化する。Fastify の `inject` を通して固定のルート登録文とエラー応答を実行する。認証情報の読取、履歴書き込み、ログイン成立・登録処理、メタ設定更新の委譲先は固定のテスト実装で、パスワード照合には固定本家と同じ `bcryptjs` を使う。外向き HTTP アダプタは、元URL・設定値を記録してからループバックの実 HTTP fake provider に転送する。例外メッセージにはこの実行環境の `fetch` と JSON parser に由来する文言が含まれる。

比較範囲は CAPTCHA と各入口の委譲境界まで。`HttpRequestService` の本家実装、実 provider、Fastify のアプリ全体、実 DB の履歴・アカウント保存、認証成立の副作用、管理設定 API は未検証。`get()` / `save()` の観測は #194 側の管理入口からの検証にも使える。

## 再実行

固定 Git object が読める checkout と、専用ディレクトリに導入した依存を指定する。依存バージョンは TypeScript 6.0.2、固定本家の `bcryptjs` 3.0.3 と Fastify 5.12.5。Node 26.13.1 で採取し、リポジトリ指定の Node 26.4.0 でも再現した。

```sh
probe_deps=$(mktemp -d /tmp/captcha-probe-deps.XXXXXX)
npm install --prefix "$probe_deps" --cache "$probe_deps/npm-cache" --ignore-scripts --no-audit --no-fund --save-exact typescript@npm:@typescript/typescript6@6.0.2 bcryptjs@3.0.3 fastify@5.12.5
BACKEND_NEXT_UPSTREAM_PATH=/path/to/git-checkout CAPTCHA_PROBE_DEPENDENCIES="$probe_deps" node docs/superpowers/compatibility/captcha/source-probe.mjs --check
node --test scripts/captcha-contract.test.mjs
```

`--write` は固定本家からの再採取に使う。`--check` は再実行結果を観測ファイルと照合する。既存 CI の `scripts/*-contract*.test.mjs` は入力と観測の対応、probe のハッシュ、代表ケースの要求・エラー・副作用を検査する。

## 実装への引き継ぎ

[#396](https://github.com/tiramiss-community/tiramiss/issues/396) の signin-flow と同じ PR で CAPTCHA を接続する。通常 HTTP 入口から同じ入力を通し、CAPTCHA 失敗でログイン成立や履歴更新が起きないことを確認する。後続の [#402](https://github.com/tiramiss-community/tiramiss/issues/402)・[#403](https://github.com/tiramiss-community/tiramiss/issues/403) の signup でも同じ処理と比較入力を利用する。backend-next の runtime、#392 の実装条件、実環境での一致確認は後続作業に残る。
