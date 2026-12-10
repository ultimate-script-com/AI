// 画面表示・人間対AIの操作・学習データの操作

import {
  BLACK,
  WHITE,
  CELL_COUNT,
  otherPlayer,
  getOwner,
  getNumber,
  getValue,
  formatNumber,
  createGameState,
  cloneGameState,
  applyAction,
} from "./game-rules.js";
import { QLearning } from "./q-learning.js";
import { LearningStorage } from "./storage.js";
import { TrainingController } from "./training.js";

const $ = (id) => document.getElementById(id);
const boardElement = $("board");
const cells = [...boardElement.querySelectorAll("[data-cell]")];

const learner = new QLearning();
const storage = new LearningStorage();
const training = new TrainingController(learner, storage);

let game = createGameState(BLACK, [0, 2]);
let history = [];
let mode = "human";
let humanColor = BLACK;
let storageReady = false;
let saving = false;

function formatRole(player) {
  if (mode === "self") return "AI";
  return player === humanColor ? "あなた" : "AI";
}

function showMessage(message) {
  $("msg").textContent = message;
}

function drawPreview(prefix, player, isCurrent) {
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
  const value = getValue(game.nextNumber[player - 1]);

  stone.textContent = game.finished ? "—" : formatNumber(value);
  stone.className = "stone " + (player === BLACK ? "black" : "white");
  playerLabel.textContent = `${player === BLACK ? "黒" : "白"}（${formatRole(player)}）`;
  roleLabel.textContent = game.finished
    ? "対局終了"
    : isCurrent
      ? "今の手番"
      : "次の手番";
  card.classList.toggle("active", !game.finished && isCurrent);
}

function draw() {
  let blackCount = 0;
  let whiteCount = 0;

  for (let index = 0; index < CELL_COUNT; index++) {
    const token = game.board[index];
    const cell = cells[index];
    cell.classList.remove("black", "white");

    if (token === 0) {
      cell.textContent = "";
      cell.setAttribute("aria-label", `${index + 1}番の空きマス`);
    } else {
      const owner = getOwner(token);
      const value = getNumber(token);
      cell.classList.add(owner === BLACK ? "black" : "white");
      cell.textContent = formatNumber(value);
      cell.setAttribute(
        "aria-label",
        `${index + 1}番、${owner === BLACK ? "黒" : "白"}、${formatNumber(value)}`,
      );
      if (owner === BLACK) blackCount++;
      else whiteCount++;
    }

    cell.disabled =
      training.running ||
      game.finished ||
      mode !== "human" ||
      game.turn !== humanColor ||
      token !== 0;
  }

  $("blackCount").textContent = blackCount;
  $("whiteCount").textContent = whiteCount;
  $("moveCount").textContent = game.moveCount;
  $("turn").textContent = game.finished
    ? "対局終了"
    : `${game.turn === BLACK ? "黒" : "白"}の番`;
  $("mode").textContent = mode === "human" ? "人間 vs AI" : "AI同士";

  drawPreview("current", game.turn, true);
  drawPreview("opponent", otherPlayer(game.turn), false);
}

function updateStats(progress = {}) {
  const {
    completed = 0,
    elapsed = 0,
    mode: trainingMode = "manual",
    target = 0,
  } = progress;
  const elapsedSeconds = elapsed / 1000;
  $("speed").textContent =
    (completed / Math.max(elapsedSeconds, 0.001)).toFixed(1) + "局/秒";
  $("elapsed").textContent = formatElapsed(elapsedSeconds);

  if (trainingMode === "episodes") {
    $("done").textContent =
      `${completed.toLocaleString()} / ${target.toLocaleString()}局`;
    $("prog").value = target ? (100 * completed) / target : 0;
  } else {
    $("done").textContent = `${completed.toLocaleString()}局（連続学習）`;
    $("prog").removeAttribute("value");
  }

  $("games").textContent = learner.games.toLocaleString();
  $("states").textContent = learner.stateCount.toLocaleString();
  $("qMemory").textContent =
    ((learner.stateCount * 9 * 4) / 1048576).toFixed(2) + " MiB";
  $("stateVisits").textContent = learner.totalStateVisits.toLocaleString();

  const stats = learner.getRecentStats();
  $("blackRate").textContent = stats.total
    ? stats.blackRate.toFixed(1) + "%"
    : "—";
  $("whiteRate").textContent = stats.total
    ? stats.whiteRate.toFixed(1) + "%"
    : "—";
  $("drawRate").textContent = stats.total
    ? stats.drawRate.toFixed(1) + "%"
    : "—";
}

function formatElapsed(seconds) {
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

function saveHistory() {
  history.push(cloneGameState(game));
}

function playHumanAction(cellIndex) {
  if (
    game.finished ||
    training.running ||
    cellIndex < 0 ||
    cellIndex >= CELL_COUNT ||
    game.board[cellIndex] !== 0
  )
    return false;

  saveHistory();
  const result = applyAction(game, cellIndex);
  if (!result.ok) {
    history.pop();
    showMessage(result.reason);
    return false;
  }

  if (result.winner) {
    showMessage(
      `${result.winner === BLACK ? "黒" : "白"}の勝利（成立ラインの和：${result.sum}）`,
    );
  } else if (result.clearedCount > 0) {
    showMessage(
      `和が0のラインを消去しました（${result.clearedCount}マス）。今回置いた石は残ります。次は${game.turn === BLACK ? "黒" : "白"}の番です。`,
    );
  } else if (result.draw) {
    showMessage("引き分け：盤面が埋まったか、同じ状態が再び現れました。");
  } else {
    showMessage(
      `${game.turn === BLACK ? "黒" : "白"}の番です（次の数字：${formatNumber(getValue(game.nextNumber[game.turn - 1]))}）。`,
    );
  }

  draw();
  return true;
}

function newGame() {
  game = createGameState(BLACK, [0, 2]);
  history = [];
  draw();
  showMessage("黒の番です（次の数字：−1）。マスを選んでください。");

  if (mode === "self" || humanColor === WHITE) setTimeout(aiMove, 100);
}

function aiMove() {
  if (
    game.finished ||
    training.running ||
    (mode === "human" && game.turn === humanColor)
  )
    return;
  const cellIndex = learner.chooseAction(game, 0, false);
  if (
    cellIndex >= 0 &&
    playHumanAction(cellIndex) &&
    mode === "self" &&
    !game.finished
  ) {
    setTimeout(aiMove, 180);
  } else if (mode === "human" && game.turn !== humanColor && !game.finished) {
    setTimeout(aiMove, 120);
  }
}

function undoMove() {
  if (training.running || history.length === 0) return;
  game = history.pop();
  if (mode === "human" && game.turn !== humanColor && history.length > 0)
    game = history.pop();
  draw();
  showMessage("手を戻しました。");
}

function changeMode() {
  mode = mode === "human" ? "self" : "human";
  $("modeBtn").textContent =
    mode === "human" ? "AI同士に切替" : "人間 vs AIに切替";
  newGame();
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

async function saveCheckpoint(silent = false) {
  if (saving) return false;
  saving = true;
  try {
    await storage.save(learner);
    if (!silent)
      $("storageStatus").textContent =
        `${learner.stateCount.toLocaleString()}状態を保存しました。`;
    return true;
  } catch (error) {
    $("storageStatus").textContent =
      "保存エラー：" + (error.message || "不明なエラー");
    return false;
  } finally {
    saving = false;
  }
}

async function initializeStorage() {
  try {
    await storage.open();
    const { metadata, records } = await storage.load();
    if (metadata) {
      learner.loadData(metadata, records);
      $("storageStatus").textContent =
        `${learner.stateCount.toLocaleString()}状態の学習データを読み込みました。`;
    } else {
      $("storageStatus").textContent =
        "新しい3×3・圧縮なしの保存領域を使用します。10秒ごとに自動保存します。";
    }
  } catch (error) {
    $("storageStatus").textContent =
      "自動保存を利用できません。JSON書き出しでバックアップしてください。";
  }
  storageReady = true;
  $("train").disabled = false;
  updateStats();
}

function readParameter(id, fallback) {
  const raw = $(id).value.trim();
  const parsed = raw === "" ? fallback : Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
}

// 学習モードの表示切り替え
$("trainMode").addEventListener("change", () => {
  const episodeMode = $("trainMode").value === "episodes";
  $("episodes").disabled = !episodeMode || training.running;
  $("modeHint").textContent = episodeMode
    ? "指定した対局数に達すると終了します。"
    : "停止ボタンを押すまで学習を続けます。10秒ごとに自動保存します。";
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
    training.running ||
    game.finished ||
    game.turn !== humanColor
  )
    return;
  if (playHumanAction(Number(cell.dataset.cell)) && !game.finished)
    setTimeout(aiMove, 120);
});

$("train").addEventListener("click", async () => {
  if (training.running || !storageReady) return;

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

  const trainingTask = training.start({
    mode: trainingMode,
    target,
    alpha: readParameter("alpha", 0.15),
    epsilon: readParameter("epsilon", 0.2),
    gamma: readParameter("gamma", 0.95),
    onProgress: updateStats,
    onSaveError: (error) => {
      $("storageStatus").textContent =
        "自動保存エラー：" + (error.message || "不明なエラー");
    },
  });
  $("train").disabled = true;
  $("stop").disabled = false;
  lockControls(true);

  const result = await trainingTask;

  $("train").disabled = false;
  $("stop").disabled = true;
  lockControls(false);
  $("trainMode").dispatchEvent(new Event("change"));
  updateStats({
    completed: result?.completed || 0,
    elapsed: result?.elapsed || 0,
    mode: trainingMode,
    target,
  });

  if (result?.reachedTarget)
    showMessage("指定した対局数の学習が完了しました。");
  else
    showMessage(
      `${(result?.completed || 0).toLocaleString()}局で学習を停止しました。`,
    );
  if (!result?.saved)
    $("storageStatus").textContent =
      "最終保存に失敗しました。JSONを書き出してバックアップしてください。";
});

$("stop").addEventListener("click", () => {
  training.stop();
  $("stop").disabled = true;
  showMessage("停止処理中です。現在の処理単位の後に保存します。");
});

$("save").addEventListener("click", async () => {
  if (await saveCheckpoint()) showMessage("学習データを保存しました。");
});

$("load").addEventListener("click", async () => {
  try {
    const { metadata, records } = await storage.load();
    if (!metadata) throw new Error("保存データがありません。");
    learner.loadData(metadata, records);
    updateStats();
    $("storageStatus").textContent =
      `${learner.stateCount.toLocaleString()}状態を読み込みました。`;
    showMessage("学習データを読み込みました。");
  } catch (error) {
    showMessage(error.message || "読み込みに失敗しました。");
  }
});

$("export").addEventListener("click", () => {
  try {
    const blob = new Blob([JSON.stringify(learner.toJSON())], {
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
  learner.clear();
  updateStats();
  try {
    await storage.reset();
    $("storageStatus").textContent = "学習データを初期化しました。";
  } catch (error) {
    $("storageStatus").textContent = "保存領域の初期化に失敗しました。";
  }
  showMessage("学習データを初期化しました。");
});

export async function initializeApp() {
  updateStats();
  draw();
  await initializeStorage();
  newGame();
}
