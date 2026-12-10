# ZERO LINE 3×3 - モジュール分割版

HTML・CSS・JavaScriptを分け、JavaScriptも処理ごとに分割したバージョンです。

## ファイル構成

```text
zero_line_3x3_modular/
├── index.html
├── style.css
├── README.md
└── js/
    ├── main.js          # アプリの起動
    ├── game-rules.js    # 盤面、数字、消去、勝敗などの基本ルール
    ├── q-learning.js    # Qテーブル、行動選択、Q値の更新
    ├── training.js      # 自己対局の繰り返しと自動保存タイミング
    ├── storage.js       # IndexedDBへの保存・読み込み
    └── ui.js            # 画面表示、ボタン、プレイヤー操作
```

## 編集する場所

- ゲームのルールを変更する場合：`js/game-rules.js`
- Q-learningの式や行動選択を変更する場合：`js/q-learning.js`
- 学習ループや自動保存間隔を変更する場合：`js/training.js`
- IndexedDBの保存方法を変更する場合：`js/storage.js`
- 画面やボタンの動作を変更する場合：`js/ui.js`
- 起動時の処理を変更する場合：`js/main.js`
- 見た目を変更する場合：`style.css`

## 実行方法

GitHub Pagesにフォルダ内のファイルを配置し、`index.html`を開いてください。JavaScriptはES Modulesを使用しています。`file://`で直接開くとブラウザの制限でモジュール読み込みが拒否される場合があるため、GitHub PagesまたはローカルHTTPサーバーで実行してください。

## 保存データ

既存の3×3軽量版と同じIndexedDB名・ゲームIDを維持しています。既存の保存データを引き継げる構成です。

## 自動保存と応答性

- 学習中の自動保存間隔：10秒
- 1回の画面更新までに実行する学習対局数：最大100局
- 停止時にも最終保存を実行

学習単位を小さくしてブラウザへ操作・描画の機会を渡し、保存間隔も短くしています。ただし、大量の状態を一度に保存する場合や、ブラウザ・端末のメモリ不足による停止を完全に防ぐものではありません。
