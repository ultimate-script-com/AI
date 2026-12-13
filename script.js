"use strict";

// 虚数三目ならべ: 3x3 の Q 学習による自己対戦と、人間 vs AI。
// プレイヤー 0 が先手。先手・後手に関係なく、手数 n 手目に i^n を打つ
// (1 手目 i^1、2 手目 i^2、3 手目 i^3、4 手目 i^4 = 1、…)。
// 石は手数 power(表示用の指数)と、規則判定用の value = power を 4 で割った余り
// (i^0=1, i^1=i, i^2=-1, i^3=-i)で持つ。

const ALPHA = 0.1;
const GAMMA = 0.99;
const EPSILON_START = 0.5;
const EPSILON_MIN = 0.02;
const EPSILON_DECAY = 0.99995;
const SLICE_MS = 16; // 画面に処理を戻すまでに学習へ使う時間
const STATUS_INTERVAL_MS = 20; // 自動対戦回数の表示を更新する間隔
const SAVE_INTERVAL_MS = 4000; // 学習結果を保存する間隔
const MAX_TURNS = 200;
const DB_NAME = "even-sanmoku-db";
const DB_STORE = "q-tables";
const MODEL_ID = "main";
// ルールや状態の表し方を変えたら +1 する(古い学習データは読み込まれなくなる)。
const RULES_VERSION = 2;

// prettier-ignore
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];
const ZEROS = Object.freeze(Array(9).fill(0)); // 未学習の状態の Q 値(読み取り専用)

const startButton = document.getElementById("start");
const stopButton = document.getElementById("stop");
const resetButton = document.getElementById("reset");
const statusElement = document.getElementById("status");
const boardElement = document.getElementById("board");
const resultElement = document.getElementById("result");
const resultMessageElement = document.getElementById("result-message");
const replayButton = document.getElementById("replay");

const RESULT_TEXT = {
  win: "あなたの勝ちです！",
  lose: "AIの勝ちです。",
  draw: "引き分けです。",
};

const qTable = new Map();
let dbPromise;
let completedGames = 0;
let training = false; // 自己対戦ループが動いている間 true
let locked = true; // 読み込み・保存・リセット中は全ボタンを無効にする
let game = null;
let humanPlayer = 0;
let gameVersion = 0; // 進行中の非同期処理(アニメーション・AIの手)を無効化する世代番号
let gameBusy = false; // アニメーション・AI思考中は盤面を操作させない
let storageWarning = "";

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

// ---------- IndexedDB ----------

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(DB_STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

// 1 回のトランザクションを Promise にする。
async function withStore(mode, operation) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(DB_STORE, mode);
    const request = operation(transaction.objectStore(DB_STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = transaction.onabort = () => {
      if (transaction.error) {
        reject(transaction.error);
      } else {
        reject(new Error("IndexedDBの処理が中断されました"));
      }
    };
  });
}

async function loadQTable() {
  const record = await withStore("readonly", (store) => store.get(MODEL_ID));
  if (record === undefined || record.rulesVersion !== RULES_VERSION) {
    return;
  }
  for (const [key, values] of record.entries) {
    if (Array.isArray(values) && values.length === 9) {
      qTable.set(key, values);
    }
  }
  completedGames = record.games;
}

function saveQTable() {
  return withStore("readwrite", (store) =>
    store.put({
      id: MODEL_ID,
      rulesVersion: RULES_VERSION,
      entries: [...qTable],
      games: completedGames,
    }),
  );
}

function deleteQTable() {
  return withStore("readwrite", (store) => store.delete(MODEL_ID));
}

// ---------- ゲームルール ----------

function createGame() {
  return {
    board: Array(9).fill(null), // null か { owner, value, power }
    current: 0,
    turns: 0,
  };
}

// 1 手目が i^1、2 手目が i^2、… と、先手・後手に関係なく手数で決まる。
function nextExponent(state) {
  return (state.turns + 1) % 4;
}

function legalActions(state) {
  return [...Array(9).keys()].filter((i) => state.board[i] === null);
}

function isDraw(state) {
  return state.turns >= MAX_TURNS || legalActions(state).length === 0;
}

// 状態は常に手番プレイヤー視点(S=自分, O=相手)で符号化する。
function stateKey(state, player) {
  let cells = "";
  for (const cell of state.board) {
    if (cell === null) {
      cells += "_";
    } else if (cell.owner === player) {
      cells += "S" + cell.value;
    } else {
      cells += "O" + cell.value;
    }
  }
  return `${nextExponent(state)}|${cells}`;
}

// 状態に対応する Q 値を返す。未学習の状態は ZEROS(すべて 0)を返す。
function getValues(state, player) {
  const values = qTable.get(stateKey(state, player));
  if (values === undefined) {
    return ZEROS;
  }
  return values;
}

// 3 マスすべてに石がある列を返す。指数の和を 4 で割った余りが 2 なら、積は −1。
function fullLines(state) {
  const lines = [];
  for (const line of LINES) {
    const stones = line.map((i) => state.board[i]);
    if (!stones.every((stone) => stone !== null)) {
      continue;
    }
    const sum = stones.reduce((total, stone) => total + stone.value, 0);
    lines.push({ line, stones, negative: sum % 4 === 2 });
  }
  return lines;
}

// 石を置き、{ winner, clearCells } を返す。盤面からの消去は呼び出し側で行う
// (対局中は消去アニメーションを挟むため)。
// 積が −1 の列は、持ち主に関係なく勝ち判定より先に消える。
// 消えずに残った列に、同じ持ち主の石が 3 つ並んでいれば、その持ち主の勝ち。
function placeStone(state, action) {
  state.board[action] = {
    owner: state.current,
    value: nextExponent(state),
    power: state.turns + 1,
  };
  state.turns++;

  const lines = fullLines(state);
  const clearCells = [
    ...new Set(lines.filter((l) => l.negative).flatMap((l) => l.line)),
  ];
  const win = lines.find(
    ({ line, stones }) =>
      !line.some((i) => clearCells.includes(i)) &&
      stones.every((s) => s.owner === stones[0].owner),
  );

  let winner = null;
  if (win !== undefined) {
    winner = win.stones[0].owner;
  }
  return { winner, clearCells };
}

function removeClearedStones(state, cells) {
  for (const index of cells) {
    state.board[index] = null;
  }
}

// ---------- 学習 ----------

function chooseAction(values, actions, epsilon) {
  if (Math.random() < epsilon) {
    return randomItem(actions);
  }
  const best = Math.max(...actions.map((a) => values[a]));
  return randomItem(actions.filter((a) => values[a] === best));
}

function trainOneGame() {
  const state = createGame();
  const epsilon = Math.max(
    EPSILON_MIN,
    EPSILON_START * EPSILON_DECAY ** completedGames,
  );

  while (true) {
    const player = state.current;
    const key = stateKey(state, player);
    let values = qTable.get(key);
    if (values === undefined) {
      values = Array(9).fill(0);
      qTable.set(key, values);
    }
    const action = chooseAction(values, legalActions(state), epsilon);
    const { winner, clearCells } = placeStone(state, action);
    removeClearedStones(state, clearCells);

    // 終局なら報酬(勝ち +1 / 負け -1 / 引き分け 0)、続行なら
    // 相手視点の最大 Q 値の符号を反転したものを更新の目標にする。
    let target = 0;
    let finished = true;
    if (winner !== null) {
      if (winner === player) {
        target = 1;
      } else {
        target = -1;
      }
    } else if (!isDraw(state)) {
      finished = false;
      state.current = 1 - player;
      const next = getValues(state, state.current);
      target = -GAMMA * Math.max(...legalActions(state).map((a) => next[a]));
    }

    values[action] += ALPHA * (target - values[action]);
    if (finished) {
      return;
    }
  }
}

// ---------- 画面 ----------

const OWNER_NAME = { human: "あなた", ai: "AI" };

function gamesText() {
  return `自動対戦回数：${completedGames.toLocaleString("ja-JP")}回`;
}

function ownerKey(player) {
  if (player === humanPlayer) {
    return "human";
  }
  return "ai";
}

function seatName(player) {
  if (player === 0) {
    return "先手";
  }
  return "後手";
}

// 対局に関するメッセージ用。保存エラーの警告があれば先頭に付ける。
function setStatus(text) {
  if (storageWarning) {
    statusElement.textContent = `${storageWarning} ${text}`;
  } else {
    statusElement.textContent = text;
  }
}

function updateControls() {
  startButton.disabled = locked || training;
  stopButton.disabled = locked || !training;
  resetButton.disabled = locked || training;
}

// 石を「i の右肩に手数」の形で作る。
function createStone(power) {
  const base = document.createElement("i");
  base.className = "imag";
  base.textContent = "i";

  const exponent = document.createElement("sup");
  exponent.textContent = power;

  const stone = document.createElement("span");
  stone.className = "stone";
  stone.append(base, exponent);
  return stone;
}

// 盤面のボタンの disabled が「いま打てるか」を表す(クリック側はそれを信頼する)。
function renderBoard() {
  const myTurn = game !== null && !gameBusy && game.current === humanPlayer;
  boardElement.replaceChildren(
    ...Array.from({ length: 9 }, (_, i) => {
      let cell = null;
      if (game !== null) {
        cell = game.board[i];
      }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.index = i;
      button.disabled = !myTurn || cell !== null;

      if (cell === null) {
        button.setAttribute("aria-label", `${i + 1}番、空きマス`);
      } else {
        const owner = ownerKey(cell.owner);
        button.append(createStone(cell.power));
        button.dataset.owner = owner;
        button.setAttribute(
          "aria-label",
          `${i + 1}番、iの${cell.power}乗、${OWNER_NAME[owner]}`,
        );
      }
      return button;
    }),
  );
}

function waitForAnimation(element) {
  return new Promise((resolve) => {
    element.addEventListener("animationend", resolve, { once: true });
    setTimeout(resolve, 1700); // アニメーションが無効な環境向けの保険
    element.classList.add("clearing");
  });
}

async function animateClearing(cells) {
  if (cells.length === 0) {
    return;
  }
  setStatus("積が−1の列を消去中…");
  const buttons = cells.map((i) =>
    boardElement.querySelector(`[data-index="${i}"]`),
  );
  await Promise.all(buttons.map(waitForAnimation));
}

function currentTurnText() {
  const name = OWNER_NAME[ownerKey(game.current)];
  return `${name}の番です（${seatName(game.current)}）。`;
}

// ---------- 対局 ----------

// 進行中の対局・アニメーション・AIの手を無効にして、結果表示を隠す。
function cancelGame() {
  gameVersion++;
  game = null;
  gameBusy = false;
  resultElement.classList.remove("show");
}

function finishGame(result) {
  gameBusy = true;
  renderBoard();
  setStatus(RESULT_TEXT[result]);
  resultMessageElement.textContent = RESULT_TEXT[result];
  resultElement.dataset.result = result;
  resultElement.classList.add("show");
}

// 人間・AI 共通の 1 手。
async function playMove(action) {
  const version = gameVersion;
  const player = game.current;
  gameBusy = true;

  const { winner, clearCells } = placeStone(game, action);
  renderBoard();

  await animateClearing(clearCells);
  if (version !== gameVersion) {
    return; // 待っている間に学習開始・リセットされた
  }

  removeClearedStones(game, clearCells);
  if (winner !== null) {
    if (winner === humanPlayer) {
      finishGame("win");
    } else {
      finishGame("lose");
    }
    return;
  }
  if (isDraw(game)) {
    finishGame("draw");
    return;
  }

  game.current = 1 - player;
  gameBusy = false;
  renderBoard();
  setStatus(currentTurnText());
  if (game.current !== humanPlayer) {
    setTimeout(() => playAIMove(version), 300);
  }
}

// 探索も Q 値の更新もせず、最善手だけを打つ。
function playAIMove(version) {
  if (version !== gameVersion) {
    return;
  }
  const values = getValues(game, game.current);
  playMove(chooseAction(values, legalActions(game), 0));
}

function startHumanGame() {
  cancelGame();
  game = createGame();
  humanPlayer = Math.floor(Math.random() * 2);
  renderBoard();
  setStatus(
    `あなたは${seatName(humanPlayer)}です。${currentTurnText()}`,
  );
  if (game.current !== humanPlayer) {
    const version = gameVersion;
    setTimeout(() => playAIMove(version), 450);
  }
}

// ---------- 学習の開始・停止・リセット ----------

async function runTraining() {
  storageWarning = "";
  let lastStatus = Date.now();
  let lastSave = Date.now();

  try {
    while (training) {
      // 1 試合ごとに画面へ戻ると遅いので、SLICE_MS ぶんまとめて学習する。
      const sliceEnd = performance.now() + SLICE_MS;
      do {
        trainOneGame();
        completedGames++;
      } while (performance.now() < sliceEnd);

      if (Date.now() - lastStatus >= STATUS_INTERVAL_MS) {
        statusElement.textContent = gamesText();
        lastStatus = Date.now();
      }
      if (Date.now() - lastSave >= SAVE_INTERVAL_MS) {
        await saveQTable();
        lastSave = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve));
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
  locked = false;
  updateControls();
  startHumanGame();
}

function startTraining() {
  if (training) return;
  cancelGame();
  training = true;
  renderBoard();
  updateControls();
  statusElement.textContent = gamesText();
  runTraining();
}

function stopTraining() {
  training = false;
  locked = true; // 保存が終わるまで操作を受け付けない
  updateControls();
  statusElement.textContent = `学習を停止して保存しています… ${gamesText()}`;
}

async function resetLearning() {
  if (
    !window.confirm(
      "保存された学習データをすべてリセットします。よろしいですか？",
    )
  ) {
    return;
  }

  cancelGame();
  locked = true;
  renderBoard();
  updateControls();
  statusElement.textContent = "学習データをリセットしています…";

  try {
    await deleteQTable();
    qTable.clear();
    completedGames = 0;
    storageWarning = "";
    statusElement.textContent =
      "学習データをリセットしました。「学習開始」を押してください。";
  } catch (error) {
    statusElement.textContent = "学習データを削除できませんでした。";
    console.error(error);
  } finally {
    locked = false;
    updateControls();
  }
}

boardElement.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button !== null && !button.disabled) {
    playMove(Number(button.dataset.index));
  }
});
startButton.addEventListener("click", startTraining);
stopButton.addEventListener("click", stopTraining);
replayButton.addEventListener("click", startHumanGame);
resetButton.addEventListener("click", resetLearning);

async function initialize() {
  // 盤面を先に描画し、IndexedDB の読み込み中も画面を表示する。
  renderBoard();
  updateControls();

  try {
    await loadQTable();
    if (qTable.size > 0) startHumanGame();
  } catch (error) {
    statusElement.textContent =
      "保存データを読み込めません。学習は開始できます。";
    console.error(error);
  }

  locked = false;
  updateControls();
}

initialize();
