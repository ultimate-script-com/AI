"use strict";

// ZERO LINE: 3x3 Q-learning self-play and human-vs-AI.

const ALPHA = 0.1;
const GAMMA = 0.99;
const EPSILON_START = 0.5;
const EPSILON_MIN = 0.02;
const EPSILON_DECAY = 0.99995;
const SAVE_EVERY_GAMES = 1000;
const MAX_TURNS = 200;
const DB_NAME = "zero-line-db";
const DB_VERSION = 1;
const DB_STORE = "models";
const MODEL_ID = "binary-odd-clear-all-first0-second1-even-win-v5";
const RULES_VERSION = 5;

// First player starts at 0; second player starts at 1.
// Each player alternates 0 and 1 on their own turns.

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

const startButton = document.getElementById("start");
const stopButton = document.getElementById("stop");
const resetButton = document.getElementById("reset");
const statusElement = document.getElementById("status");
const boardElement = document.getElementById("board");
const resultElement = document.getElementById("result");
const resultMessageElement = document.getElementById("result-message");
const replayButton = document.getElementById("replay");

const qTable = new Map();
let dbPromise;
let completedGames = 0;
let nextTrainingFirstMover = Math.random() < 0.5 ? 0 : 1;
let training = false;
let game = null;
let humanPlayer = 0;
let gameVersion = 0;
let gameBusy = false;
let storageWarning = "";

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(DB_STORE)) {
        database.createObjectStore(DB_STORE, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

async function loadQTable() {
  const database = await openDatabase();

  const record = await new Promise((resolve, reject) => {
    const transaction = database.transaction(DB_STORE, "readonly");
    const request = transaction.objectStore(DB_STORE).get(MODEL_ID);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });

  if (!record || record.rulesVersion !== RULES_VERSION) return;

  if (Array.isArray(record.entries)) {
    for (const entry of record.entries) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
      if (!Array.isArray(entry[1]) || entry[1].length !== 9) continue;
      qTable.set(entry[0], entry[1].map(Number));
    }
  }

  completedGames = Number.isFinite(record.games) ? record.games : 0;
  if (record.nextFirstMover === 0 || record.nextFirstMover === 1) {
    nextTrainingFirstMover = record.nextFirstMover;
  }
}

async function saveQTable() {
  const database = await openDatabase();
  const record = {
    id: MODEL_ID,
    rulesVersion: RULES_VERSION,
    entries: Array.from(qTable.entries()),
    games: completedGames,
    nextFirstMover: nextTrainingFirstMover,
  };

  await new Promise((resolve, reject) => {
    const transaction = database.transaction(DB_STORE, "readwrite");
    transaction.objectStore(DB_STORE).put(record);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error || new Error("保存が中断されました"));
  });
}

async function deleteQTable() {
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(DB_STORE, "readwrite");
    transaction.objectStore(DB_STORE).delete(MODEL_ID);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error || new Error("削除が中断されました"));
  });
}

function createGame(firstMover) {
  return {
    board: Array(9).fill(null),
    moveCounts: [0, 0],
    firstMover,
    current: firstMover,
    turns: 0,
  };
}

function nextStoneValue(gameState, player) {
  const startingValue = player === gameState.firstMover ? 0 : 1;
  return (startingValue + gameState.moveCounts[player]) % 2;
}

function legalActions(gameState) {
  const actions = [];
  for (let i = 0; i < 9; i++) {
    if (gameState.board[i] === null) actions.push(i);
  }
  return actions;
}

// State is always encoded from the current player's point of view.
function stateKey(gameState, player) {
  const opponent = 1 - player;
  const cells = gameState.board
    .map((cell) => {
      if (cell === null) return "_";
      const owner = cell.owner === player ? "S" : "O";
      return owner + String(cell.value);
    })
    .join("");

  return [
    nextStoneValue(gameState, player),
    nextStoneValue(gameState, opponent),
    cells,
  ].join("|");
}

function getTrainingQValues(key) {
  let values = qTable.get(key);
  if (!values) {
    values = Array(9).fill(0);
    qTable.set(key, values);
  }
  return values;
}

function chooseAction(values, actions, epsilon) {
  if (Math.random() < epsilon) return randomItem(actions);

  let bestValue = -Infinity;
  let bestActions = [];

  for (const action of actions) {
    const value = values[action];
    if (value > bestValue) {
      bestValue = value;
      bestActions = [action];
    } else if (value === bestValue) {
      bestActions.push(action);
    }
  }

  return randomItem(bestActions);
}

function winnerOf(gameState) {
  for (const line of LINES) {
    const [a, b, c] = line;
    const first = gameState.board[a];
    const second = gameState.board[b];
    const third = gameState.board[c];

    if (!first || !second || !third) continue;
    if (first.owner !== second.owner || first.owner !== third.owner) continue;

    // Victory requires three same-owner stones whose total is even.
    const sum = first.value + second.value + third.value;
    if (sum % 2 === 0) return first.owner;
  }

  return null;
}

function oddSumCells(gameState) {
  const cells = new Set();

  for (const line of LINES) {
    const stones = line.map((index) => gameState.board[index]);
    if (stones.some((stone) => stone === null)) continue;

    const sum = stones.reduce((total, stone) => total + stone.value, 0);
    if (sum % 2 === 0) continue;

    // Clear all three stones in every odd-sum line, including the last move.
    for (const index of line) cells.add(index);
  }

  return [...cells];
}

function placeStone(gameState, action) {
  const player = gameState.current;
  const value = nextStoneValue(gameState, player);

  gameState.board[action] = { owner: player, value };
  gameState.moveCounts[player]++;
  gameState.turns++;

  // Victory is checked before any odd-sum clearing.
  const winner = winnerOf(gameState);
  if (winner !== null) {
    return { winner, clearCells: [] };
  }

  return {
    winner: null,
    clearCells: oddSumCells(gameState),
  };
}

function removeClearedStones(gameState, clearCells) {
  for (const index of clearCells) {
    gameState.board[index] = null;
  }
}

function updateQ(key, action, target) {
  const values = getTrainingQValues(key);
  values[action] += ALPHA * (target - values[action]);
}

function trainOneGame(firstMover) {
  const gameState = createGame(firstMover);

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const player = gameState.current;
    const key = stateKey(gameState, player);
    const actions = legalActions(gameState);
    if (actions.length === 0) return;

    const epsilon = Math.max(
      EPSILON_MIN,
      EPSILON_START * Math.pow(EPSILON_DECAY, completedGames),
    );
    const action = chooseAction(getTrainingQValues(key), actions, epsilon);
    const result = placeStone(gameState, action);

    if (result.winner !== null) {
      updateQ(key, action, result.winner === player ? 1 : -1);
      return;
    }

    removeClearedStones(gameState, result.clearCells);

    const nextActions = legalActions(gameState);
    if (nextActions.length === 0 || turn === MAX_TURNS - 1) {
      updateQ(key, action, 0);
      return;
    }

    const nextPlayer = 1 - player;
    const nextKey = stateKey(gameState, nextPlayer);
    const nextValues = qTable.get(nextKey) || Array(9).fill(0);
    let maxNextValue = -Infinity;

    for (const nextAction of nextActions) {
      if (nextValues[nextAction] > maxNextValue) {
        maxNextValue = nextValues[nextAction];
      }
    }

    // The next state is viewed from the opponent's perspective.
    updateQ(key, action, -GAMMA * maxNextValue);
    gameState.current = nextPlayer;
  }
}

function renderBoard(disabled = false) {
  boardElement.replaceChildren();

  for (let i = 0; i < 9; i++) {
    const cell = game ? game.board[i] : null;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.index = String(i);
    button.disabled =
      disabled ||
      gameBusy ||
      !game ||
      game.current !== humanPlayer ||
      cell !== null;

    if (cell) {
      button.textContent = String(cell.value);
      button.dataset.owner = cell.owner === humanPlayer ? "human" : "ai";
      button.setAttribute(
        "aria-label",
        `${i + 1}番、${cell.value}、${cell.owner === humanPlayer ? "あなた" : "AI"}`,
      );
    } else {
      button.textContent = "";
      button.setAttribute("aria-label", `${i + 1}番、空きマス`);
    }

    boardElement.append(button);
  }
}

function waitForAnimation(element) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      element.removeEventListener("animationend", finish);
      resolve();
    };

    element.addEventListener("animationend", finish, { once: true });
    // Fallback in case animations are disabled by the browser.
    setTimeout(finish, 1700);
    element.classList.add("clearing");
  });
}

async function animateClearing(clearCells) {
  if (clearCells.length === 0) return;

  statusElement.textContent = "奇数の列を消去中…";
  const elements = clearCells
    .map((index) => boardElement.querySelector(`[data-index="${index}"]`))
    .filter(Boolean);

  await Promise.all(elements.map(waitForAnimation));
  removeClearedStones(game, clearCells);
  renderBoard();
}

function currentTurnText() {
  const playerName = game.current === humanPlayer ? "あなた" : "AI";
  const role = game.current === game.firstMover ? "先手" : "後手";
  return `${playerName}の番です（${role}）。`;
}

function finishHumanGame(message, version) {
  if (version !== gameVersion) return;
  gameBusy = true;
  startButton.disabled = false;
  stopButton.disabled = true;
  resetButton.disabled = false;
  renderBoard(true);
  statusElement.textContent = message;
  resultMessageElement.textContent = message;
  resultElement.dataset.result = message.startsWith("あなたの勝ち")
    ? "win"
    : message.startsWith("AIの勝ち")
      ? "lose"
      : "draw";
  resultElement.classList.add("show");
}

async function playHumanMove(action, version) {
  if (!game || version !== gameVersion || gameBusy || training) return;
  if (game.current !== humanPlayer || game.board[action] !== null) return;

  gameBusy = true;
  startButton.disabled = true;
  const player = game.current;
  const result = placeStone(game, action);
  renderBoard(true);

  if (result.winner !== null) {
    const message =
      result.winner === humanPlayer ? "あなたの勝ちです！" : "AIの勝ちです。";
    finishHumanGame(message, version);
    return;
  }

  await animateClearing(result.clearCells);
  if (version !== gameVersion || training) return;

  if (legalActions(game).length === 0 || game.turns >= MAX_TURNS) {
    finishHumanGame("引き分けです。", version);
    return;
  }

  game.current = 1 - player;
  gameBusy = false;
  startButton.disabled = false;
  renderBoard();
  statusElement.textContent = `${storageWarning ? storageWarning + " " : ""}${currentTurnText()}`;

  if (game.current !== humanPlayer) {
    setTimeout(() => playAIMove(version), 300);
  }
}

async function playAIMove(version) {
  if (!game || version !== gameVersion || training || gameBusy) return;
  if (game.current === humanPlayer) return;

  gameBusy = true;
  startButton.disabled = true;
  const player = game.current;
  const key = stateKey(game, player);
  const actions = legalActions(game);
  if (actions.length === 0) {
    finishHumanGame("引き分けです。", version);
    return;
  }

  // No exploration and no Q-value updates during human-vs-AI play.
  const values = qTable.get(key) || Array(9).fill(0);
  const action = chooseAction(values, actions, 0);
  const result = placeStone(game, action);
  renderBoard(true);

  if (result.winner !== null) {
    const message =
      result.winner === humanPlayer ? "あなたの勝ちです！" : "AIの勝ちです。";
    finishHumanGame(message, version);
    return;
  }

  await animateClearing(result.clearCells);
  if (version !== gameVersion || training) return;

  if (legalActions(game).length === 0 || game.turns >= MAX_TURNS) {
    finishHumanGame("引き分けです。", version);
    return;
  }

  game.current = 1 - player;
  gameBusy = false;
  startButton.disabled = false;
  renderBoard();
  statusElement.textContent = currentTurnText();
}

function startHumanGame() {
  gameVersion++;
  gameBusy = false;
  humanPlayer = Math.random() < 0.5 ? 0 : 1;
  const firstMover = Math.random() < 0.5 ? 0 : 1;
  game = createGame(firstMover);
  startButton.disabled = false;
  stopButton.disabled = true;
  resetButton.disabled = false;
  renderBoard();
  resultElement.classList.remove("show");
  resultMessageElement.textContent = "";
  delete resultElement.dataset.result;
  statusElement.textContent = `${storageWarning ? storageWarning + " " : ""}あなたは${humanPlayer === firstMover ? "先手" : "後手"}です。${currentTurnText()}`;

  if (game.current !== humanPlayer) {
    const version = gameVersion;
    setTimeout(() => playAIMove(version), 450);
  }
}

async function runTraining() {
  storageWarning = "";
  try {
    while (training) {
      trainOneGame(nextTrainingFirstMover);
      nextTrainingFirstMover = 1 - nextTrainingFirstMover;
      completedGames++;
      statusElement.textContent = `自動対戦回数：${completedGames.toLocaleString("ja-JP")}回`;

      if (completedGames % SAVE_EVERY_GAMES === 0) {
        await saveQTable();
      }

      // 1試合ごとに画面へ処理を戻し、回数表示と停止操作を反映する。
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } catch (error) {
    storageWarning = "学習または保存でエラーが発生しました。";
    console.error(error);
  }

  try {
    await saveQTable();
  } catch (error) {
    storageWarning = "学習結果を保存できませんでした。";
    console.error(error);
  }

  training = false;
  startButton.disabled = false;
  stopButton.disabled = true;
  startHumanGame();
}

function startTraining() {
  if (training) return;

  gameVersion++;
  game = null;
  gameBusy = false;
  training = true;
  renderBoard(true);
  resultElement.classList.remove("show");
  resultMessageElement.textContent = "";
  delete resultElement.dataset.result;
  statusElement.textContent = `自動対戦回数：${completedGames.toLocaleString("ja-JP")}回`;
  startButton.disabled = true;
  stopButton.disabled = false;
  resetButton.disabled = true;
  runTraining();
}

function stopTraining() {
  if (!training) return;
  training = false;
  stopButton.disabled = true;
  statusElement.textContent = `学習を停止して保存しています… 自動対戦回数：${completedGames.toLocaleString("ja-JP")}回`;
}

async function resetLearning() {
  if (
    training ||
    !window.confirm(
      "保存された学習データをすべてリセットします。よろしいですか？",
    )
  )
    return;

  gameVersion++;
  game = null;
  gameBusy = true;
  startButton.disabled = true;
  stopButton.disabled = true;
  resetButton.disabled = true;
  statusElement.textContent = "学習データをリセットしています…";
  renderBoard(true);
  resultElement.classList.remove("show");
  resultMessageElement.textContent = "";
  delete resultElement.dataset.result;

  try {
    await deleteQTable();
    qTable.clear();
    completedGames = 0;
    nextTrainingFirstMover = Math.random() < 0.5 ? 0 : 1;
    storageWarning = "";
    statusElement.textContent =
      "学習データをリセットしました。「学習開始」を押してください。";
  } catch (error) {
    statusElement.textContent = "学習データを削除できませんでした。";
    console.error(error);
  } finally {
    gameBusy = false;
    startButton.disabled = false;
    stopButton.disabled = true;
    resetButton.disabled = false;
    renderBoard(true);
  }
}

boardElement.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-index]");
  if (!button) return;
  const action = Number(button.dataset.index);
  if (!Number.isInteger(action) || action < 0 || action > 8) return;
  playHumanMove(action, gameVersion);
});

startButton.addEventListener("click", startTraining);
stopButton.addEventListener("click", stopTraining);
replayButton.addEventListener("click", startHumanGame);
resetButton.addEventListener("click", resetLearning);

async function initialize() {
  // 盤面を先に描画し、IndexedDBの読み込み中も画面を表示する。
  renderBoard(true);
  startButton.disabled = true;
  stopButton.disabled = true;
  resetButton.disabled = true;

  try {
    await loadQTable();
    if (qTable.size > 0) {
      startButton.disabled = false;
      stopButton.disabled = true;
      resetButton.disabled = false;
      startHumanGame();
    } else {
      statusElement.textContent = "「学習開始」を押してください。";
      startButton.disabled = false;
      resetButton.disabled = false;
    }
  } catch (error) {
    statusElement.textContent =
      "保存データを読み込めません。学習は開始できます。";
    startButton.disabled = false;
    resetButton.disabled = false;
    console.error(error);
  }
}

initialize();
