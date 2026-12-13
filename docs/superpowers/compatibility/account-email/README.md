# アカウント用メールの検証と送信 #334

固定本家 `8e07cf085adf7009583d234a208e30436f020e26` の `EmailService` と `email-address/available` を比較した。[入力](corpus.json) と [本家の観測結果](observations.json) に同じケース ID を付け、バックエンドの結合テストで照合する。

| 対象 | 比較内容 |
| --- | --- |
| 形式・重複・禁止ドメイン | 形式 → 認証済アドレスの完全一致 → 外部検証 → 禁止ドメインの順。禁止リストはドメインとサブドメインに適用し、アドレスのドメイン側を小文字化する。未確認のアドレスは重複とみなさない。 |
| 外部検証 | 有効な VerifyMail → TrueMail → 内蔵 validator の順。要求先・メソッド・ヘッダー、ローカル宛先の許可、返却理由と優先順位を比較する。VerifyMail の要求失敗は HTTP 500、TrueMail の要求失敗は `{ available: false, reason: 'network' }`。両外部サービスの一部の形式判定は本家で公開理由が `null` になる。内蔵 validator の形式不正は `format` になる。 |
| SMTP | 無効時は接続なし。送信元・宛先・件名・plain text と、サニタイズ・CSS インライン化後の HTML を照合する。空ユーザーでの STARTTLS 省略、認証と STARTTLS、直接 TLS、HTTP CONNECT を実通信で比較する。固定本家と同じ Nodemailer 構成では SOCKS 指定は `EPROXY` で拒否される。 |
| 送信失敗の境界 | SMTP 受信拒否は `sendEmail()` の Promise を reject し、送信を再試行しない。本家の管理者送信は await、通報メールは Promise を `Promise.all` に戻す。登録・ログイン・アドレス確認・パスワード再発行・一部保守は送信完了を待たずに進む。 |

本家側では固定サービス本体、形式・禁止ドメイン判定、API endpoint と入力検証、共通エラーの変換・出力を実行する。DI、プロフィール照会、外向き HTTP 接続は比較用の実装で接続し、照会条件や要求を記録する。ループバック上の HTTP・SMTP は実際の通信を使い、MX の応答はテストの指定値を使う。固定リビジョンの呼び出し箇所は構文木から区別する。SMTP では同版 Nodemailer を使い、可変の MIME boundary、時刻、Message-ID を比較項目から除く。

新実装の公開 API は実 PostgreSQL と通常の HTTP リスナーを使う。固定 VerifyMail URL は記録後にループバックへ接続し、TrueMail は設定されたループバック URL へ通常の外向き HTTP を通す。送信側は本番と同じ組み立てで Meta から設定を読み、SMTP プロキシのケースは YAML の `proxySmtp` から通信までを通す。比較のエラー項目は公開メッセージ、コード、ID、種別、入力エラー詳細。VerifyMail の接続・応答失敗では、本家は `error.info.e` に診断項目を付ける。新実装は同じ診断項目を返し、メッセージと例外種別には固定値を使う。比較記録には本家の診断項目の名前だけを残す。

設定更新と `admin/send-email`（#545）、登録・ログイン・アドレス確認の送信経路、通報・保守の送信元は各担当で接続する。外部の実サービス及び本家サーバー全体は比較対象外。

## 再実行

リポジトリ指定の Node.js を使い、固定 Git object が参照できる checkout で実行する。結合テストには専用 PostgreSQL・Redis、TLS fixture の生成には OpenSSL が必要。

```sh
pnpm install --frozen-lockfile --filter backend-next...
pnpm --filter backend-next... build
node docs/superpowers/compatibility/account-email/source-probe.mjs
pnpm --filter backend-next test:integration test/integration/account-email.test.ts
pnpm --filter backend-next test test/unit/composition/http-app.test.ts test/unit/config.test.ts
```

保存済み観測との再照合にはオプションなしで実行する。意図的な再採取には `--write` を渡す。
