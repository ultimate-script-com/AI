// ZERO LINEの基本ルール

export const BOARD_SIZE = 3;
export const CELL_COUNT = BOARD_SIZE * BOARD_SIZE;
export const ACTION_COUNT = CELL_COUNT;
export const BLACK = 1;
export const WHITE = 2;
export const GAME_ID = "zero-line-3x3-no-symmetry-triangle-start-minus1-zero-v2";

// 横・縦・斜めの判定ライン
export const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6]
];

// プレイヤーと駒の情報
export const otherPlayer = player => player === BLACK ? WHITE : BLACK;

export function getOwner(token) {
  if (token >= 1 && token <= 4) return BLACK;
  if (token >= 5 && token <= 8) return WHITE;
  return 0;
}

export function getNumber(token) {
  if (token < 1 || token > 8) return 0;
  const phase = token <= 4 ? token - 1 : token - 5;
  return getValue(phase);
}

export function getToken(player, phase) {
  return player === BLACK ? phase + 1 : phase + 5;
}

// 三角波の順番：−1 → 0 → +1 → 0 → 繰り返し
export function getValue(phase) {
  return [-1, 0, 1, 0][phase];
}

export function formatNumber(value) {
  return value < 0 ? "−1" : value > 0 ? "+1" : "0";
}

// 盤面・手番・次に使う数字からQ状態のキーを作る
export function createStateKey(board, player, nextNumbers) {
  return board.join("") + "|" + player + "|" + nextNumbers[0] + nextNumbers[1];
}

export function getLegalActions(board) {
  const actions = [];
  for (let i = 0; i < CELL_COUNT; i++) {
    if (board[i] === 0) actions.push(i);
  }
  return actions;
}

export function isBoardFull(board) {
  for (let i = 0; i < CELL_COUNT; i++) {
    if (board[i] === 0) return false;
  }
  return true;
}

// 和が0のラインを消し、今回置いた石を残す。その後、勝利ラインを調べる。
export function resolveLines(board, placedCell) {
  const zeroSumLines = [];

  for (const line of LINES) {
    const first = board[line[0]];
    const second = board[line[1]];
    const third = board[line[2]];
    if (!first || !second || !third) continue;

    const sum = getNumber(first) + getNumber(second) + getNumber(third);
    if (sum === 0) zeroSumLines.push(line);
  }

  const cellsToClear = new Set();
  for (const line of zeroSumLines) {
    for (const cell of line) {
      if (cell !== placedCell) cellsToClear.add(cell);
    }
  }
  for (const cell of cellsToClear) board[cell] = 0;

  let winner = 0;
  let winningSum = 0;
  let winningLine = null;

  for (const line of LINES) {
    const first = board[line[0]];
    const second = board[line[1]];
    const third = board[line[2]];
    if (!first || !second || !third) continue;

    const color = getOwner(first);
    if (color !== getOwner(second) || color !== getOwner(third)) continue;

    const sum = getNumber(first) + getNumber(second) + getNumber(third);
    if (sum !== 0) {
      winner = color;
      winningSum = sum;
      winningLine = line;
      break;
    }
  }

  return {
    winner,
    sum: winningSum,
    winningLine,
    clearedCount: cellsToClear.size,
    keptPlacedStone: zeroSumLines.some(line => line.includes(placedCell))
  };
}

export function createGameState(startingPlayer = BLACK, nextNumbers = null) {
  const initialNumbers = nextNumbers ?? (startingPlayer === BLACK ? [0, 1] : [1, 0]);
  const state = {
    board: new Uint8Array(CELL_COUNT),
    turn: startingPlayer,
    lastMover: 0,
    moveCount: 0,
    finished: false,
    winner: 0,
    nextNumber: initialNumbers.slice(),
    seenStates: new Set()
  };
  state.seenStates.add(createStateKey(state.board, state.turn, state.nextNumber));
  return state;
}

export function cloneGameState(state) {
  return {
    board: state.board.slice(),
    turn: state.turn,
    lastMover: state.lastMover,
    moveCount: state.moveCount,
    finished: state.finished,
    winner: state.winner,
    nextNumber: state.nextNumber.slice(),
    seenStates: new Set(state.seenStates)
  };
}

// 1手を適用し、数字の更新・手番交代・ライン消去・勝敗判定を行う
export function applyAction(state, cellIndex) {
  if (state.finished) return { ok: false, reason: "対局は終了しています。" };
  if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= CELL_COUNT) {
    return { ok: false, reason: "マスの指定が正しくありません。" };
  }
  if (state.board[cellIndex] !== 0) return { ok: false, reason: "そのマスは既に埋まっています。" };
  if (state.lastMover === state.turn) return { ok: false, reason: "連続して打つことはできません。" };

  const player = state.turn;
  const phase = state.nextNumber[player - 1];
  const placedValue = getValue(phase);

  state.board[cellIndex] = getToken(player, phase);
  state.nextNumber[player - 1] = (phase + 1) % 4;
  state.moveCount++;

  // ライン消去の有無に関係なく、次の手番は必ず相手に移す
  state.lastMover = player;
  state.turn = otherPlayer(player);

  const lineResult = resolveLines(state.board, cellIndex);
  if (lineResult.winner) {
    state.winner = lineResult.winner;
    state.finished = true;
  } else if (isBoardFull(state.board)) {
    state.winner = 0;
    state.finished = true;
  }

  if (!state.finished) {
    const key = createStateKey(state.board, state.turn, state.nextNumber);
    if (state.seenStates.has(key)) {
      state.winner = 0;
      state.finished = true;
    } else {
      state.seenStates.add(key);
    }
  }

  return {
    ok: true,
    player,
    placedValue,
    ...lineResult,
    finished: state.finished,
    gameWinner: state.winner,
    draw: state.finished && state.winner === 0
  };
}

export function formatDuration(seconds) {
  if (seconds < 60) return seconds.toFixed(1) + "秒";
  if (seconds < 3600) return Math.floor(seconds / 60) + "分" + Math.floor(seconds % 60) + "秒";
  return Math.floor(seconds / 3600) + "時間" + Math.floor(seconds % 3600 / 60) + "分";
}
