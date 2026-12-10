(function main() {
  "use strict";

  // 基本設定
  const SIZE = 3;
  const CELL_COUNT = SIZE * SIZE;
  const ACTION_COUNT = CELL_COUNT;
  const BLACK = 1;
  const WHITE = 2;
  const $ = (id) => document.getElementById(id);
  const boardElement = $("board");
  const cells = [...boardElement.querySelectorAll("[data-cell]")];

  // 横・縦・斜めの8本の判定ライン
  const LINES = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];

  // 駒番号：黒−1, 黒0, 黒+1, 白−1, 白0, 白+1
  const other = (player) => (player === BLACK ? WHITE : BLACK);
  const owner = (token) =>
    token >= 1 && token <= 3 ? BLACK : token >= 4 && token <= 6 ? WHITE : 0;
  const numberOf = (token) =>
    token === 1 || token === 4 ? -1 : token === 3 || token === 6 ? 1 : 0;
  const tokenFor = (player, phase) =>
    player === BLACK ? phase + 1 : phase + 4;
  const valueFor = (phase) => [-1, 0, 1][phase];
  const numberText = (value) => (value < 0 ? "−1" : value > 0 ? "+1" : "0");
  const stateKey = (position, player, nextNumbers) =>
    position.join("") + "|" + player + "|" + nextNumbers[0] + nextNumbers[1];

  // ゲームの進行状態
  let board = new Uint8Array(CELL_COUNT);
  let turn = BLACK;
  let lastMover = 0;
  let moveCount = 0;
  let finished = false;
  let winner = 0;
  let mode = "human";
  let humanColor = BLACK;
  let nextNumber = [0, 2];
  let history = [];
  let seenStates = new Set();

  // Q-learningのデータ
  const qTable = new Map();
  const dirtyStates = new Set();
  let games = 0;
  let recentResults = [];
  let totalStateVisits = 0;
  let learning = false;
  let database = null;
  let storageReady = false;
  let saving = false;

  // 状態に対応するQ値を取得する。新規状態は必要な場合だけ登録する。
  function getQValues(key, create = true) {
    let values = qTable.get(key);
    if (!values && create) {
      values = new Float32Array(ACTION_COUNT);
      qTable.set(key, values);
      dirtyStates.add(key);
    }
    return values || null;
  }

  // 現在の盤面で選べる空きマスを返す。
  function legalActions(position) {
    const actions = [];
    for (let i = 0; i < CELL_COUNT; i++) {
      if (position[i] === 0) actions.push(i);
    }
    return actions;
  }

  // ε-greedyで行動を選ぶ。盤面の回転・反転によるQ状態圧縮は行わない。
  function chooseAction(position, player, nextNumbers, epsilon, create = true) {
    const actions = legalActions(position);
    if (actions.length === 0) return -1;

    const key = stateKey(position, player, nextNumbers);
    const values = getQValues(key, create);

    if (Math.random() < epsilon || !values) {
      return actions[(Math.random() * actions.length) | 0];
    }

    let bestValue = -Infinity;
    let bestActions = [];
    for (const action of actions) {
      const value = values[action];
      if (value > bestValue + 1e-8) {
        bestValue = value;
        bestActions = [action];
      } else if (Math.abs(value - bestValue) < 1e-8) {
        bestActions.push(action);
      }
    }
    return bestActions[(Math.random() * bestActions.length) | 0];
  }

  // 3マスが埋まったラインを調べ、合計0のラインを消去してから勝敗を判定する。
  // 消去するライン上でも、今回置いた石だけは盤面に残す。
  function resolveLines(position, placedCell) {
    const zeroLines = [];

    for (const line of LINES) {
      const [a, b, c] = line.map((index) => position[index]);
      if (!a || !b || !c) continue;
      if (numberOf(a) + numberOf(b) + numberOf(c) === 0) zeroLines.push(line);
    }

    const clearCells = new Set();
    for (const line of zeroLines) {
      for (const cell of line) {
        if (cell !== placedCell) clearCells.add(cell);
      }
    }
    for (const cell of clearCells) position[cell] = 0;

    // ゼロ和ラインの消去後に、同色3マス・合計0以外のラインがあるか調べる。
    let lineWinner = 0;
    let winningSum = 0;
    for (const line of LINES) {
      const [a, b, c] = line.map((index) => position[index]);
      if (!a || owner(a) !== owner(b) || owner(a) !== owner(c)) continue;
      const sum = numberOf(a) + numberOf(b) + numberOf(c);
      if (sum !== 0) {
        lineWinner = owner(a);
        winningSum = sum;
        break;
      }
    }

    return {
      winner: lineWinner,
      sum: winningSum,
      clearedCount: clearCells.size,
      keptPlacedStone: zeroLines.some((line) => line.includes(placedCell)),
    };
  }

  function isFull(position) {
    for (let i = 0; i < CELL_COUNT; i++) {
      if (position[i] === 0) return false;
    }
    return true;
  }

  function formatRole(player) {
    if (mode === "self") return "AI";
    return player === humanColor ? "あなた" : "AI";
  }

  function draw() {
    let blackCount = 0;
    let whiteCount = 0;

    for (let i = 0; i < CELL_COUNT; i++) {
      const token = board[i];
      const cell = cells[i];
      cell.classList.remove("black", "white");

      if (token === 0) {
        cell.textContent = "";
        cell.setAttribute("aria-label", `${i + 1}番の空きマス`);
      } else {
        const player = owner(token);
        const value = numberOf(token);
        cell.classList.add(player === BLACK ? "black" : "white");
        cell.textContent = numberText(value);
        cell.setAttribute(
          "aria-label",
          `${i + 1}番、${player === BLACK ? "黒" : "白"}、${numberText(value)}`,
        );
        if (player === BLACK) blackCount++;
        else whiteCount++;
      }

      cell.disabled =
        learning ||
        finished ||
        mode !== "human" ||
        turn !== humanColor ||
        token !== 0;
    }

    $("blackCount").textContent = blackCount;
    $("whiteCount").textContent = whiteCount;
    $("moveCount").textContent = moveCount;
    $("turn").textContent = finished
      ? "対局終了"
      : `${turn === BLACK ? "黒" : "白"}の番`;
    $("mode").textContent = mode === "human" ? "人間 vs AI" : "AI同士";

    updatePreview("current", turn, true);
    updatePreview("opponent", other(turn), false);
  }

  function updatePreview(prefix, player, isCurrent) {
    const card = $(
      prefix === "current" ? "currentPreviewCard" : "opponentPreviewCard",
    );
    const stone = $(
      prefix === "current" ? "currentPreviewStone" : "opponentPreviewStone",
    );
    const playerLabel = $(
      prefix === "current" ? "currentPreviewPlayer" : "opponentPreviewPlayer",
    );
    const roleLabel = $(
      prefix === "current" ? "currentPreviewRole" : "opponentPreviewRole",
    );

    const value = valueFor(nextNumber[player - 1]);
    stone.textContent = finished ? "—" : numberText(value);
    stone.className = "stone " + (player === BLACK ? "black" : "white");
    playerLabel.textContent = `${player === BLACK ? "黒" : "白"}（${formatRole(player)}）`;
    roleLabel.textContent = finished
      ? "対局終了"
      : isCurrent
        ? "今の手番"
        : "次の手番";
    card.classList.toggle("active", !finished && isCurrent);
  }

  function showMessage(text) {
    $("msg").textContent = text;
  }

  function saveHistory() {
    history.push({
      board: board.slice(),
      turn,
      lastMover,
      moveCount,
      finished,
      winner,
      nextNumber: nextNumber.slice(),
      seenStates: new Set(seenStates),
    });
  }

  function playAction(cellIndex) {
    if (
      finished ||
      learning ||
      cellIndex < 0 ||
      cellIndex >= CELL_COUNT ||
      board[cellIndex] !== 0
    )
      return false;
    if (lastMover === turn) {
      showMessage("連続して打つことはできません。相手の手番を待ってください。");
      return false;
    }

    saveHistory();
    const player = turn;
    const phase = nextNumber[player - 1];
    const placedValue = valueFor(phase);

    board[cellIndex] = tokenFor(player, phase);
    nextNumber[player - 1] = (phase + 1) % 3;
    moveCount++;

    // 消去が発生しても、着手は1回だけ消費し、必ず相手へ手番を渡す。
    lastMover = player;
    turn = other(player);

    const result = resolveLines(board, cellIndex);
    if (result.winner) {
      winner = result.winner;
      finished = true;
      showMessage(
        `${winner === BLACK ? "黒" : "白"}の勝利（成立ラインの和：${result.sum}）`,
      );
    } else if (result.clearedCount > 0) {
      showMessage(
        `和が0のラインを消去しました（${result.clearedCount}マス）。今回置いた石は残ります。次は${turn === BLACK ? "黒" : "白"}の番です。`,
      );
    } else {
      showMessage(
        `${turn === BLACK ? "黒" : "白"}の番です（次の数字：${numberText(valueFor(nextNumber[turn - 1]))}）。`,
      );
    }

    if (!finished && isFull(board)) {
      finished = true;
      winner = 0;
      showMessage("引き分け：9マスが埋まりました。");
    }

    if (!finished) {
      const signature = stateKey(board, turn, nextNumber);
      if (seenStates.has(signature)) {
        finished = true;
        winner = 0;
        showMessage("引き分け：同じ盤面・手番・数字の状態が再び現れました。");
      } else {
        seenStates.add(signature);
      }
    }

    draw();
    return true;
  }

  function newGame() {
    board = new Uint8Array(CELL_COUNT);
    turn = BLACK;
    lastMover = 0;
    moveCount = 0;
    finished = false;
    winner = 0;
    history = [];
    nextNumber = [0, 2]; // 黒は−1、白は+1から開始
    seenStates = new Set([stateKey(board, turn, nextNumber)]);
    draw();
    showMessage("黒の番です（次の数字：−1）。マスを選んでください。");

    if (mode === "self" || humanColor === WHITE) {
      setTimeout(aiMove, 100);
    }
  }

  function aiMove() {
    if (finished || learning || (mode === "human" && turn === humanColor))
      return;
    const cellIndex = chooseAction(board, turn, nextNumber, 0, false);
    if (
      cellIndex >= 0 &&
      playAction(cellIndex) &&
      mode === "self" &&
      !finished
    ) {
      setTimeout(aiMove, 180);
    }
  }

  function undoMove() {
    if (learning || history.length === 0) return;

    function restore(saved) {
      board = saved.board;
      turn = saved.turn;
      lastMover = saved.lastMover;
      moveCount = saved.moveCount;
      finished = saved.finished;
      winner = saved.winner;
      nextNumber = saved.nextNumber.slice();
      seenStates = new Set(saved.seenStates);
    }

    restore(history.pop());
    if (mode === "human" && turn !== humanColor && history.length > 0) {
      restore(history.pop());
    }
    draw();
    showMessage("手を戻しました。");
  }

  function changeMode() {
    mode = mode === "human" ? "self" : "human";
    $("modeBtn").textContent =
      mode === "human" ? "AI同士に切替" : "人間 vs AIに切替";
    newGame();
  }

  // 1局分の自己対局を行い、終了後にQ値を逆順で更新する。
  function trainOne(epsilon, alpha, gamma) {
    const startingPlayer = games % 2 === 0 ? BLACK : WHITE;
    let position = new Uint8Array(CELL_COUNT);
    let player = startingPlayer;
    let nextNumbers = startingPlayer === BLACK ? [0, 2] : [2, 0];
    let lastMoverInGame = 0;
    let gameWinner = 0;
    const trajectory = [];
    const visited = new Set([stateKey(position, player, nextNumbers)]);

    while (true) {
      if (lastMoverInGame === player) {
        throw new Error("自己対局で連続手が発生しました。");
      }

      const key = stateKey(position, player, nextNumbers);
      totalStateVisits++;
      getQValues(key, true);
      const action = chooseAction(position, player, nextNumbers, epsilon, true);
      if (action < 0) break;

      trajectory.push({ key, action, player, position: position.slice() });
      const phase = nextNumbers[player - 1];
      position[action] = tokenFor(player, phase);
      nextNumbers[player - 1] = (phase + 1) % 3;

      lastMoverInGame = player;
      player = other(player);

      const result = resolveLines(position, action);
      if (result.winner) {
        gameWinner = result.winner;
        break;
      }
      if (isFull(position)) break;

      const signature = stateKey(position, player, nextNumbers);
      if (visited.has(signature)) break;
      visited.add(signature);
    }

    for (let i = trajectory.length - 1; i >= 0; i--) {
      const step = trajectory[i];
      const terminal = i === trajectory.length - 1;
      let target = 0;

      if (terminal) {
        target = gameWinner === 0 ? 0 : gameWinner === step.player ? 1 : -1;
      } else {
        const nextStep = trajectory[i + 1];
        const nextQ = qTable.get(nextStep.key);
        if (nextQ) {
          let maxQ = -Infinity;
          for (const action of legalActions(nextStep.position)) {
            if (nextQ[action] > maxQ) maxQ = nextQ[action];
          }
          if (maxQ !== -Infinity) target = -gamma * maxQ;
        }
      }

      const values = qTable.get(step.key);
      if (values) {
        values[step.action] += alpha * (target - values[step.action]);
        dirtyStates.add(step.key);
      }
    }

    games++;
    recentResults.push(
      gameWinner === BLACK ? 1 : gameWinner === WHITE ? 0 : -1,
    );
    if (recentResults.length > 100) recentResults.shift();
  }

  function formatDuration(seconds) {
    if (seconds < 60) return seconds.toFixed(1) + "秒";
    if (seconds < 3600)
      return Math.floor(seconds / 60) + "分" + Math.floor(seconds % 60) + "秒";
    return (
      Math.floor(seconds / 3600) +
      "時間" +
      Math.floor((seconds % 3600) / 60) +
      "分"
    );
  }

  function updateStats(
    done = 0,
    elapsed = 0,
    trainingMode = "manual",
    target = 0,
  ) {
    $("speed").textContent =
      (done / Math.max(elapsed / 1000, 0.001)).toFixed(1) + "局/秒";
    $("elapsed").textContent = formatDuration(elapsed / 1000);
    if (trainingMode === "episodes") {
      $("done").textContent =
        `${done.toLocaleString()} / ${target.toLocaleString()}局`;
      $("prog").value = target ? (100 * done) / target : 0;
    } else {
      $("done").textContent = `${done.toLocaleString()}局（連続学習）`;
      $("prog").removeAttribute("value");
    }

    $("games").textContent = games.toLocaleString();
    $("states").textContent = qTable.size.toLocaleString();
    $("qMemory").textContent =
      ((qTable.size * ACTION_COUNT * 4) / 1048576).toFixed(2) + " MiB";
    $("stateVisits").textContent = totalStateVisits.toLocaleString();

    const count = recentResults.length;
    const blackWins = recentResults.filter((result) => result === 1).length;
    const whiteWins = recentResults.filter((result) => result === 0).length;
    const draws = recentResults.filter((result) => result === -1).length;
    $("blackRate").textContent = count
      ? ((blackWins / count) * 100).toFixed(1) + "%"
      : "—";
    $("whiteRate").textContent = count
      ? ((whiteWins / count) * 100).toFixed(1) + "%"
      : "—";
    $("drawRate").textContent = count
      ? ((draws / count) * 100).toFixed(1) + "%"
      : "—";
  }

  function lockControls(locked) {
    for (const id of [
      "new",
      "undo",
      "modeBtn",
      "humanColor",
      "trainMode",
      "episodes",
      "save",
      "load",
      "export",
      "reset",
      "alpha",
      "epsilon",
      "gamma",
    ]) {
      $(id).disabled = locked;
    }
    draw();
  }

  // IndexedDBにQ状態を保存する。JSON変換せずFloat32Arrayのまま保存する。
  const DB_NAME = "zero-line-3x3-no-symmetry-cyclic-minus1-0-plus1-v1";
  const DB_VERSION = 1;
  const STATE_STORE = "qstates";
  const META_STORE = "metadata";

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("このブラウザではIndexedDBを利用できません。"));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STATE_STORE))
          db.createObjectStore(STATE_STORE);
        if (!db.objectStoreNames.contains(META_STORE))
          db.createObjectStore(META_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error("保存領域を開けませんでした。"));
    });
  }

  function saveToDatabase() {
    return new Promise((resolve, reject) => {
      if (!database) {
        reject(new Error("IndexedDBを利用できません。"));
        return;
      }
      const transaction = database.transaction(
        [STATE_STORE, META_STORE],
        "readwrite",
      );
      const stateStore = transaction.objectStore(STATE_STORE);
      const metaStore = transaction.objectStore(META_STORE);

      for (const key of dirtyStates) {
        const values = qTable.get(key);
        if (values) stateStore.put(values, key);
      }
      metaStore.put(
        {
          version: 1,
          game: "zero-line-3x3-no-symmetry-cyclic-minus1-0-plus1",
          games,
          recentResults,
          totalStateVisits,
          savedAt: Date.now(),
        },
        "main",
      );

      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () =>
        reject(transaction.error || new Error("保存に失敗しました。"));
      transaction.onabort = () =>
        reject(transaction.error || new Error("保存が中断されました。"));
    });
  }

  function loadFromDatabase() {
    return new Promise((resolve, reject) => {
      if (!database) {
        reject(new Error("IndexedDBを利用できません。"));
        return;
      }

      qTable.clear();
      dirtyStates.clear();
      const transaction = database.transaction(
        [STATE_STORE, META_STORE],
        "readonly",
      );
      const stateStore = transaction.objectStore(STATE_STORE);
      const metaRequest = transaction.objectStore(META_STORE).get("main");
      let metadata = null;

      metaRequest.onsuccess = () => {
        metadata = metaRequest.result || null;
      };
      metaRequest.onerror = () =>
        reject(
          metaRequest.error || new Error("学習情報を読み込めませんでした。"),
        );

      const cursorRequest = stateStore.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) {
          qTable.set(cursor.key, cursor.value);
          cursor.continue();
        }
      };
      cursorRequest.onerror = () =>
        reject(
          cursorRequest.error || new Error("Q状態を読み込めませんでした。"),
        );
      transaction.oncomplete = () => resolve(metadata);
      transaction.onerror = () =>
        reject(transaction.error || new Error("読み込みに失敗しました。"));
    });
  }

  async function saveCheckpoint(silent = false) {
    if (saving) return false;
    saving = true;
    try {
      if (!database)
        throw new Error(
          "IndexedDBを利用できません。JSONを書き出してバックアップしてください。",
        );
      await saveToDatabase();
      dirtyStates.clear();
      if (!silent)
        $("storageStatus").textContent =
          `${qTable.size.toLocaleString()}状態を保存しました。`;
      return true;
    } catch (error) {
      $("storageStatus").textContent =
        "保存エラー：" + (error.message || "不明なエラー");
      return false;
    } finally {
      saving = false;
    }
  }

  function applyMetadata(metadata) {
    if (
      !metadata ||
      metadata.game !== "zero-line-3x3-no-symmetry-cyclic-minus1-0-plus1"
    ) {
      throw new Error("このゲーム形式の保存データではありません。");
    }
    games = metadata.games || 0;
    recentResults = Array.isArray(metadata.recentResults)
      ? metadata.recentResults
      : [];
    totalStateVisits = metadata.totalStateVisits || 0;
    updateStats();
  }

  async function initializeStorage() {
    try {
      database = await openDatabase();
      const metadata = await loadFromDatabase();
      if (metadata) {
        applyMetadata(metadata);
        $("storageStatus").textContent =
          `${qTable.size.toLocaleString()}状態の学習データを読み込みました。`;
      } else {
        $("storageStatus").textContent =
          "新しい3×3・圧縮なしの保存領域を使用します。1分ごとに自動保存します。";
      }
    } catch (error) {
      database = null;
      $("storageStatus").textContent =
        "自動保存を利用できません。JSON書き出しでバックアップしてください。";
    }
    storageReady = true;
    $("train").disabled = false;
  }

  // 学習モードに応じて対局数入力と進捗バーを切り替える。
  $("trainMode").addEventListener("change", () => {
    const episodeMode = $("trainMode").value === "episodes";
    $("episodes").disabled = !episodeMode;
    $("modeHint").textContent = episodeMode
      ? "指定した対局数に達すると終了します。"
      : "停止ボタンを押すまで学習を続けます。1分ごとに自動保存します。";
    if (!episodeMode) $("prog").removeAttribute("value");
    else $("prog").value = 0;
  });

  $("new").addEventListener("click", newGame);
  $("undo").addEventListener("click", undoMove);
  $("modeBtn").addEventListener("click", changeMode);
  $("humanColor").addEventListener("change", () => {
    humanColor = Number($("humanColor").value);
    newGame();
  });

  boardElement.addEventListener("click", (event) => {
    const cell = event.target.closest("[data-cell]");
    if (
      !cell ||
      mode !== "human" ||
      learning ||
      finished ||
      turn !== humanColor
    )
      return;
    const index = Number(cell.dataset.cell);
    if (playAction(index) && !finished) setTimeout(aiMove, 120);
  });

  $("train").addEventListener("click", async () => {
    if (learning || !storageReady) return;

    const trainingMode = $("trainMode").value;
    const target =
      trainingMode === "episodes"
        ? Math.max(
            1,
            Math.min(
              100000000,
              Math.floor(Number($("episodes").value) || 1000000),
            ),
          )
        : 0;
    function readParameter(id, fallback) {
      const raw = $(id).value.trim();
      const parsed = raw === "" ? fallback : Number(raw);
      return Number.isFinite(parsed)
        ? Math.max(0, Math.min(1, parsed))
        : fallback;
    }
    const alpha = readParameter("alpha", 0.15);
    const epsilon = readParameter("epsilon", 0.2);
    const gamma = readParameter("gamma", 0.95);

    learning = true;
    $("train").disabled = true;
    $("stop").disabled = false;
    lockControls(true);

    const start = performance.now();
    let completed = 0;
    let lastSave = start;
    let lastDisplay = start;
    const CHUNK_SIZE = 500;

    while (learning && (trainingMode === "manual" || completed < target)) {
      for (let i = 0; i < CHUNK_SIZE && learning; i++) {
        if (trainingMode === "episodes" && completed >= target) break;
        trainOne(epsilon, alpha, gamma);
        completed++;
      }

      const now = performance.now();
      if (now - lastDisplay >= 500 || !learning) {
        updateStats(completed, now - start, trainingMode, target);
        lastDisplay = now;
      }
      if (now - lastSave >= 60000) {
        await saveCheckpoint(true);
        lastSave = performance.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const elapsed = performance.now() - start;
    updateStats(completed, elapsed, trainingMode, target);
    learning = false;
    $("train").disabled = false;
    $("stop").disabled = true;
    lockControls(false);
    $("trainMode").dispatchEvent(new Event("change"));
    await saveCheckpoint(true);

    if (trainingMode === "episodes" && completed >= target) {
      showMessage("指定した対局数の学習が完了しました。");
    } else {
      showMessage(`${completed.toLocaleString()}局で学習を停止しました。`);
    }
  });

  $("stop").addEventListener("click", () => {
    learning = false;
    $("stop").disabled = true;
    showMessage("停止処理中です。現在の処理単位の後に保存します。");
  });

  $("save").addEventListener("click", async () => {
    if (await saveCheckpoint()) showMessage("学習データを保存しました。");
  });

  $("load").addEventListener("click", async () => {
    try {
      const metadata = await loadFromDatabase();
      if (!metadata) throw new Error("保存データがありません。");
      applyMetadata(metadata);
      $("storageStatus").textContent =
        `${qTable.size.toLocaleString()}状態を読み込みました。`;
      showMessage("学習データを読み込みました。");
    } catch (error) {
      showMessage(error.message || "読み込みに失敗しました。");
    }
  });

  $("export").addEventListener("click", () => {
    try {
      const data = {
        version: 1,
        game: "zero-line-3x3-no-symmetry-cyclic-minus1-0-plus1",
        games,
        recentResults,
        totalStateVisits,
        q: [...qTable].map(([key, values]) => [key, Array.from(values)]),
      };
      const blob = new Blob([JSON.stringify(data)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "zero-line-3x3-qlearning.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showMessage("JSONを書き出しました。");
    } catch (error) {
      showMessage("書き出しに失敗しました：" + (error.message || ""));
    }
  });

  $("reset").addEventListener("click", async () => {
    if (!confirm("3×3・Q状態圧縮なしの学習データを初期化しますか？")) return;

    qTable.clear();
    dirtyStates.clear();
    games = 0;
    recentResults = [];
    totalStateVisits = 0;
    updateStats();

    if (database) {
      try {
        const transaction = database.transaction(
          [STATE_STORE, META_STORE],
          "readwrite",
        );
        transaction.objectStore(STATE_STORE).clear();
        transaction.objectStore(META_STORE).delete("main");
        await new Promise((resolve, reject) => {
          transaction.oncomplete = resolve;
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
        $("storageStatus").textContent = "学習データを初期化しました。";
      } catch (error) {
        $("storageStatus").textContent = "保存領域の初期化に失敗しました。";
      }
    }
    showMessage("学習データを初期化しました。");
  });

  // 起動時に保存データを読み込み、新しい対局を開始する。
  updateStats();
  draw();
  initializeStorage();
  newGame();
})();
