# 7. `application` と `config`

この章は、リファクタ（#766）が終わったときの、一番下の2つの層の形を書く。

この2つの層の役割は次のとおり。

- **置くもの**: `application` には、複数の層が使う言葉（7.1）。`config` には、設定の読み込みと、設定の型（7.2）。
- **置かないもの**: 業務の判断（→ 第5章）。DB・Redis・外部への通信の実装（→ 第6章）。
- **関連する検査**: `layers.allow` が適用される（守り方は 7.2、7.5）。`application` は、どの層も import しない。`config` が import してよい層は、`application` だけ。型だけの import も同じ扱いにする。import の循環（`cycles`）も、この2つの層を含めて調べる。

## 決まり

- **7.1 `application` には、複数の層が使う契約と、どの層にも依存しない共通の定義を置く。DB・Redis・通信の実装と、業務の判断を置かない。**
  - 型と、小さなエラーのクラスが中心。ほかに、どの層も import しない定義（値の一覧、純粋な解析の関数、Promise を待つ関数）を置いてよい。
  - 置いてあるもの: logger の型、ログ専用のエラー（`DiagnosticError`）、トランザクションを開く口の型（`TransactionRunner`）、外向きの HTTP の口の型、並べて始めた処理の全件の完了を待つ関数（`settleAll`。6.19）、ホスト名の正規化と、自分のサーバーかの判定。
  - logger の実装、トランザクションの実装、通信の実装は、`platform` に置く。
  - `http` と `platform` のように、互いを import できない2つの層が同じ型を使うときは、使う側で型を宣言するか、ここへ置く（4.13）。
  - 1つの層だけが使うものは、その層に置く。
- **7.2 設定の読み込みと、設定の型は、`config` に置く。`config` は、`platform` と `modules` を import しない。**
  - 設定の型と、`modules` や `platform` が、同じ型や値の一覧を使うときは、`application` に1つ置く（7.1。例: 検索の範囲 `SearchScope`、ID の方式の一覧）。同じ型を、それぞれの側で宣言しない。
  - なぜ: 設定の型は、`platform`・`composition`・`http` が広く import する。`config` を上の層に置くと、その全部が逆向きの import になる。
- **7.3 `modules` は、`config` を import しない。設定の値は、`composition` が、組み立てのときに引数で渡す。**
  - 同じ設定の値を、呼び出しのたびに書かない。関数を作るときに1回渡す。例: ロールの計算に使う上限の値（3.22）。
  - DB に保存されたサーバーの設定は、別の扱いにする（6.4）。
- **7.4 `composition`・`http`・`platform` は、`config` の型を import してよい。値は、引数で受け取った設定から読む。**
- **7.5 `application` は、どの層も import しない。`config` が import してよい層は、`application` だけ（7.2）。型だけの import も同じ扱いにする。**

## 間違えやすいところ

選びやすい別の書き方と、判断に使う決まりの番号。

- logger の実装を、`application` に置く → 7.1
- 設定の型に、`modules` の型をそのまま使う。または、同じ型を `config` にも書く → 7.2
- UseCase の中で、設定のファイルを読む → 7.3
