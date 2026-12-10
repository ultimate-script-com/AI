// Q-learningの状態管理・行動選択・学習更新

import {
  BLACK,
  WHITE,
  ACTION_COUNT,
  createGameState,
  createStateKey,
  getLegalActions,
  applyAction,
} from "./game-rules.js";

export class QLearning {
  constructor() {
    this.qTable = new Map();
    this.dirtyStates = new Set();
    this.games = 0;
    this.recentResults = [];
    this.totalStateVisits = 0;
  }

  get stateCount() {
    return this.qTable.size;
  }

  // 状態に対応するQ値を取得する。必要な場合だけ新しい状態を登録する。
  getQValues(key, create = true) {
    let values = this.qTable.get(key);
    if (!values && create) {
      values = new Float32Array(ACTION_COUNT);
      this.qTable.set(key, values);
      this.dirtyStates.add(key);
    }
    return values || null;
  }

  // ε-greedyで空きマスを選択する。
  chooseAction(state, epsilon = 0, create = true) {
    const actions = getLegalActions(state.board);
    if (actions.length === 0) return -1;

    const key = createStateKey(state.board, state.turn, state.nextNumber);
    const values = this.getQValues(key, create);

    if (Math.random() < epsilon || !values) {
      return actions[(Math.random() * actions.length) | 0];
    }

    let bestValue = -Infinity;
    const bestActions = [];
    for (const action of actions) {
      const value = values[action];
      if (value > bestValue + 1e-8) {
        bestValue = value;
        bestActions.length = 0;
        bestActions.push(action);
      } else if (Math.abs(value - bestValue) < 1e-8) {
        bestActions.push(action);
      }
    }
    return bestActions[(Math.random() * bestActions.length) | 0];
  }

  // 1局の自己対局を実行し、終了後にQ値を逆方向へ更新する。
  trainOne(epsilon, alpha, gamma) {
    // 先手を対局ごとに交代し、先手−1・後手+1から開始し、それぞれ −1 → 0 → +1 → 0 の順で繰り返す。
    const startingPlayer = this.games % 2 === 0 ? BLACK : WHITE;
    const startingNumbers = startingPlayer === BLACK ? [0, 2] : [2, 0];
    const game = createGameState(startingPlayer, startingNumbers);
    const trajectory = [];

    while (!game.finished) {
      const key = createStateKey(game.board, game.turn, game.nextNumber);
      this.totalStateVisits++;
      this.getQValues(key, true);

      const action = this.chooseAction(game, epsilon, true);
      if (action < 0) break;

      trajectory.push({
        key,
        action,
        player: game.turn,
        boardBeforeAction: game.board.slice(),
      });

      const result = applyAction(game, action);
      if (!result.ok) throw new Error("自己対局中に不正な行動が発生しました。");
    }

    // 相手のQ値は自分にとって反対の価値なので、次状態の最大Q値を引く。
    for (let index = trajectory.length - 1; index >= 0; index--) {
      const step = trajectory[index];
      const isLastStep = index === trajectory.length - 1;
      let target = 0;

      if (isLastStep) {
        target = game.winner === 0 ? 0 : game.winner === step.player ? 1 : -1;
      } else {
        const nextStep = trajectory[index + 1];
        const nextValues = this.qTable.get(nextStep.key);
        if (nextValues) {
          let maximumNextValue = -Infinity;
          for (const action of getLegalActions(nextStep.boardBeforeAction)) {
            if (nextValues[action] > maximumNextValue)
              maximumNextValue = nextValues[action];
          }
          if (maximumNextValue !== -Infinity)
            target = -gamma * maximumNextValue;
        }
      }

      const values = this.qTable.get(step.key);
      if (values) {
        values[step.action] += alpha * (target - values[step.action]);
        this.dirtyStates.add(step.key);
      }
    }

    this.games++;
    this.recentResults.push(
      game.winner === BLACK ? 1 : game.winner === WHITE ? 0 : -1,
    );
    if (this.recentResults.length > 100) this.recentResults.shift();

    return game.winner;
  }

  getRecentStats() {
    const total = this.recentResults.length;
    const blackWins = this.recentResults.filter(
      (result) => result === 1,
    ).length;
    const whiteWins = this.recentResults.filter(
      (result) => result === 0,
    ).length;
    const draws = this.recentResults.filter((result) => result === -1).length;
    return {
      total,
      blackWins,
      whiteWins,
      draws,
      blackRate: total ? (blackWins / total) * 100 : 0,
      whiteRate: total ? (whiteWins / total) * 100 : 0,
      drawRate: total ? (draws / total) * 100 : 0,
    };
  }

  getMetadata() {
    return {
      version: 1,
      game: "zero-line-3x3-no-symmetry-triangle-minus1-0-plus1-0",
      games: this.games,
      recentResults: this.recentResults.slice(),
      totalStateVisits: this.totalStateVisits,
      savedAt: Date.now(),
    };
  }

  loadData(metadata, records) {
    this.qTable.clear();
    this.dirtyStates.clear();
    for (const [key, values] of records) {
      this.qTable.set(
        key,
        values instanceof Float32Array ? values : Float32Array.from(values),
      );
    }

    this.games = metadata?.games || 0;
    this.recentResults = Array.isArray(metadata?.recentResults)
      ? metadata.recentResults.slice(-100)
      : [];
    this.totalStateVisits = metadata?.totalStateVisits || 0;
  }

  clear() {
    this.qTable.clear();
    this.dirtyStates.clear();
    this.games = 0;
    this.recentResults = [];
    this.totalStateVisits = 0;
  }

  markSaved() {
    this.dirtyStates.clear();
  }

  toJSON() {
    return {
      ...this.getMetadata(),
      q: [...this.qTable].map(([key, values]) => [key, Array.from(values)]),
    };
  }
}
