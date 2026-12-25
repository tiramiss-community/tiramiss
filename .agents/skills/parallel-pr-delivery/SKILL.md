---
name: parallel-pr-delivery
description: 親Issueやバックログから着手可能な作業を選び、複数Issueを並行して実装・独立レビュー・PR監視まで進める。単発のコード修正やPR状態の照会だけには適用しない。
---

# 並行PR作業

最初に [共通の手順](../../references/parallel-pr-delivery.md) を読み、それに従う。着手対象の選び方、引き継ぎ、レビューの条件、PRと監視の終了条件は、すべてそこにある。ここには、Codexでの担当の起動方法だけを書く。

## 工程に合わせて担当を起動する

どの担当を独立させるかは、共通の手順の「担当の構成を決める」に従う。次の表は、独立させるときの設定。

| 担当定義 | 配置と推論強度 |
| --- | --- |
| [総括](../../../.codex/agents/delivery_coordinator.toml) | 全体で1人、Astra 6.3 medium。親が担当できれば兼任する。 |
| [リーダー](../../../.codex/agents/delivery_lead.toml) | 条件に当たるIssueにだけ1人、Sol 6.1 high。仕様や互換性の難しい判断が要るIssueではAstra 6.3 mediumを選ぶ。 |
| [実装](../../../.codex/agents/delivery_implementer.toml) | Issueごとに1人から開始、Sol 6.1 medium。定型変更はlow、複数層の原因調査はhigh。編集・検証範囲を分離できる場合に増員する。 |
| [独立レビュー](../../../.codex/agents/delivery_reviewer.toml) | Issueごとに1人、Astra 6.3 medium。検証可能な差分ができたら起動する。 |
| [CI・Webレビュー監視](../../../.codex/agents/delivery_monitor.toml) | 条件に当たるときだけ、全PR共通で1人。Terra 6.1 medium、複雑な失敗の切り分けはhigh。 |

ネストした委任ができない環境では、総括がリーダーの指示を対象の担当へ渡す。子は、対応するツールでは `fork_turns=none` で起動する。

選んだモデルと推論強度が担当TOMLの既定値と一致するときは名前付き担当を使う。指定が異なる場合や名前付き担当が使えない場合は、通常の子にTOMLの担当指示を渡し、選んだモデルと推論強度を明示して起動する（対応するツールでは `fork_turns=none`）。利用できない設定は明示する。

担当の完了報告は、その担当を起動した側にだけ届く。リーダーを置いたIssueの実装・独立レビューは、リーダーが起動する。途中でリーダーを置いたときは、総括が起動した前の実装担当を `followup_task` で再開しない（返事が総括に届き、リーダーは受け取れない）。前の担当が止まっていることを確かめ、同じworktreeで新しい実装担当を起動して、前の担当の最後の報告を渡す。

### Ultracodeを使う判断

総括・リーダー・実装・レビューは、並行して答えられる具体的な問いがあるときに利用できる。総括ならIssue間の依存調査、リーダーなら先行実装と検収根拠の調査、実装者なら複数入口の影響調査、レビュー担当なら互換性と失敗時の副作用の独立検証が候補になる。単独で判断できる変更はそのまま進める。

総括が利用可能な並行数・予算を配分し、リーダーがIssue内の実行を調整する。同じIssueでは原則同時に1実行とし、総括の横断調査とも対象を照合する。各担当は配分内で問い・終了条件を決め、結果と根拠を引き継ぐ。実装の書き込みを分ける場合はリーダーが所有範囲を割り当てる。

## 比較記録の担当

必要な場合だけ、プロジェクトエージェント `evidence_inventory`（Luna）または `evidence_maintainer`（Terra）を使う。定義は現在のworktreeの [evidence_inventory](../../../.codex/agents/evidence_inventory.toml) と [evidence_maintainer](../../../.codex/agents/evidence_maintainer.toml) にある。個人用の同名定義より、このworktree内の定義を参照する。利用クライアントが名前付きエージェントを扱えない場合は、該当TOMLのmodel・reasoning・developer_instructionsを明示して通常の子として起動する。利用できないモデルを黙って置換しない。
