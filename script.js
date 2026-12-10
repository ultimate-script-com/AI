(function main() {
  "use strict";
  const N = 5,
    CELLS = N * N,
    ACTIONS = CELLS,
    BLACK = 1,
    WHITE = 2,
    other = (c) => 3 - c;
  const $ = (id) => document.getElementById(id),
    cv = $("board"),
    cx = cv.getContext("2d");
  // 5×5盤上の、横・縦・斜めの連続した3マスの組み合わせを作成する。
  function createLines() {
    const lines = [];
    // 横方向
    for (let r = 0; r < N; r++)
      for (let c = 0; c <= N - 3; c++)
        lines.push([r * N + c, r * N + c + 1, r * N + c + 2]);
    // 縦方向
    for (let r = 0; r <= N - 3; r++)
      for (let c = 0; c < N; c++)
        lines.push([r * N + c, (r + 1) * N + c, (r + 2) * N + c]);
    // 左上から右下への斜め
    for (let r = 0; r <= N - 3; r++)
      for (let c = 0; c <= N - 3; c++)
        lines.push([r * N + c, (r + 1) * N + c + 1, (r + 2) * N + c + 2]);
    // 右上から左下への斜め
    for (let r = 0; r <= N - 3; r++)
      for (let c = 2; c < N; c++)
        lines.push([r * N + c, (r + 1) * N + c - 1, (r + 2) * N + c - 2]);
    return lines;
  }
  const LINES = createLines();
  let board = new Uint8Array(CELLS),
    turn = BLACK,
    lastMover = 0,
    moves = 0,
    over = false,
    winner = 0,
    mode = "human",
    human = BLACK,
    history = [],
    nextDigit = [0, 2],
    seenPositions = new Set(),
    lastEvent = "";
  let Q = new Map(),
    dirty = new Set(),
    games = 0,
    results = [],
    running = false,
    db = null,
    storageReady = false,
    saveBusy = false,
    equivalentStateCount = 0,
    totalStateVisits = 0;
  const legalBuffer = new Uint8Array(ACTIONS),
    decodedBoard = new Uint8Array(CELLS);
  // 各マスを回転・反転する8種類のD4変換。元index -> 変換後index。
  function transformedIndex(index, t) {
    let r = (index / N) | 0,
      c = index % N;
    if (t >= 4) c = N - 1 - c;
    switch (t & 3) {
      case 1: {
        const old = r;
        r = c;
        c = N - 1 - old;
        break;
      }
      case 2:
        r = N - 1 - r;
        c = N - 1 - c;
        break;
      case 3: {
        const old = r;
        r = N - 1 - c;
        c = old;
        break;
      }
    }
    return r * N + c;
  }
  const TRANSFORM_MAPS = Array.from({ length: 8 }, (_, t) =>
    Uint8Array.from({ length: CELLS }, (_, i) => transformedIndex(i, t)),
  );
  function transformString(s, t) {
    const map = TRANSFORM_MAPS[t],
      out = Array(CELLS);
    for (let i = 0; i < CELLS; i++) out[map[i]] = s[i];
    return out.join("");
  }
  function canonicalState(x, p, next) {
    let best = "",
      bestTransform = 0,
      orbitSize = 0,
      variants = [];
    for (let t = 0; t < 8; t++) {
      const map = TRANSFORM_MAPS[t],
        out = Array(CELLS);
      for (let i = 0; i < CELLS; i++) out[map[i]] = String(x[i]);
      const text = out.join("");
      variants.push(text);
      if (!variants.slice(0, t).includes(text)) orbitSize++;
      if (t === 0 || text < best) {
        best = text;
        bestTransform = t;
      }
    }
    let stabilizerMask = 0;
    for (let g = 0; g < 8; g++)
      if (transformString(best, g) === best) stabilizerMask |= 1 << g;
    return {
      key: best + "|" + p + "|" + next[0] + next[1],
      transform: bestTransform,
      stabilizerMask,
      orbitSize,
    };
  }
  function owner(token) {
    return token >= 1 && token <= 3
      ? BLACK
      : token >= 4 && token <= 6
        ? WHITE
        : 0;
  }
  function numericValue(token) {
    if (token === 1 || token === 4) return -1;
    if (token === 3 || token === 6) return 1;
    return 0;
  }
  function tokenFor(player, phase) {
    return player === BLACK ? 1 + phase : 4 + phase;
  }
  function valueFor(player, phase) {
    return [-1, 0, 1][phase];
  }
  function stateSignature(x, p, next) {
    return x.join("") + "|" + p + "|" + next[0] + next[1];
  }
  function decodeStateKey(k, out) {
    const first = k.indexOf("|"),
      second = k.indexOf("|", first + 1),
      boardKey = k.slice(0, first);
    for (let i = 0; i < CELLS; i++) out[i] = boardKey.charCodeAt(i) - 48;
    return {
      player: Number(k.slice(first + 1, second)),
      next: [Number(k[second + 1]), Number(k[second + 2])],
    };
  }
  function fillLegal(x, out = legalBuffer) {
    let count = 0;
    for (let i = 0; i < CELLS; i++) if (x[i] === 0) out[count++] = i;
    return count;
  }
  function resolveLines(x, placedCell = -1) {
    // 3マスがすべて埋まったラインは、駒の色の組み合わせに関係なく、数字の合計が0なら直ちに消去する。
    const zeroLines = [];
    for (const line of LINES) {
      const a = x[line[0]],
        b = x[line[1]],
        c = x[line[2]];
      if (!a || !b || !c) continue;
      const sum = numericValue(a) + numericValue(b) + numericValue(c);
      if (sum === 0) zeroLines.push(line);
    }
    // 合計が0になったライン上のマスを消去する。ただし、今回置いた石だけは残す。
    // 複数のゼロ和ラインが交差している場合も、今回置いた石は1つだけ残す。
    const cleared = new Set();
    for (const line of zeroLines)
      for (const cell of line) if (cell !== placedCell) cleared.add(cell);
    for (const cell of cleared) x[cell] = 0;
    const keptPlacedStone =
      placedCell >= 0 && zeroLines.some((line) => line.includes(placedCell));
    // ゼロ和ラインを消去した後、同じ色の3マスが揃い、合計が0以外のラインが残っていれば、その色の勝利とする。
    let winningColor = 0,
      winningLine = null,
      winningSum = 0;
    for (const line of LINES) {
      const a = x[line[0]],
        b = x[line[1]],
        c = x[line[2]];
      if (!a || owner(a) !== owner(b) || owner(a) !== owner(c)) continue;
      const sum = numericValue(a) + numericValue(b) + numericValue(c);
      if (sum !== 0) {
        winningColor = owner(a);
        winningLine = line;
        winningSum = sum;
        break;
      }
    }
    return {
      winner: winningColor,
      line: winningLine,
      sum: winningSum,
      cleared: [...cleared],
      clearedLines: zeroLines.length,
      keptPlacedStone,
    };
  }
  function getValues(info, create = true) {
    let v = Q.get(info.key);
    if (!v && create) {
      v = new Float32Array(ACTIONS);
      Q.set(info.key, v);
      dirty.add(info.key);
      equivalentStateCount += info.orbitSize;
    }
    return v || null;
  }
  function chooseAction(x, info, eps) {
    const count = fillLegal(x, legalBuffer);
    if (!count) return -1;
    const q = getValues(info),
      map = TRANSFORM_MAPS[info.transform];
    if (Math.random() < eps) return legalBuffer[(Math.random() * count) | 0];
    let best = -Infinity,
      ties = 0,
      chosen = legalBuffer[0];
    for (let i = 0; i < count; i++) {
      const cell = legalBuffer[i],
        canonicalAction = map[cell],
        val = q ? q[canonicalAction] : 0;
      if (val > best + 1e-8) {
        best = val;
        ties = 1;
        chosen = cell;
      } else if (Math.abs(val - best) < 1e-8) {
        ties++;
        if (((Math.random() * ties) | 0) === 0) chosen = cell;
      }
    }
    return chosen;
  }
  function updateSymmetricActions(q, action, stabilizerMask, newValue) {
    let seen = 0;
    for (let g = 0; g < 8; g++)
      if (stabilizerMask & (1 << g)) {
        const index = TRANSFORM_MAPS[g][action],
          bit = 1 << index;
        if (!(seen & bit)) {
          q[index] = newValue;
          seen |= bit;
        }
      }
  }
  function nextValue(player, phase) {
    return valueFor(player, phase);
  }
  function draw() {
    const w = cv.width,
      margin = 30,
      side = w - margin * 2,
      cell = side / N;
    cx.fillStyle = "#d9b77b";
    cx.fillRect(0, 0, w, w);
    cx.fillStyle = "#e2c28f";
    cx.fillRect(margin, margin, side, side);
    cx.strokeStyle = "#59472e";
    cx.lineWidth = 4;
    for (let i = 0; i <= N; i++) {
      const p = margin + i * cell;
      cx.beginPath();
      cx.moveTo(p, margin);
      cx.lineTo(p, margin + side);
      cx.stroke();
      cx.beginPath();
      cx.moveTo(margin, p);
      cx.lineTo(margin + side, p);
      cx.stroke();
    }
    let blacks = 0,
      whites = 0;
    for (let i = 0; i < CELLS; i++) {
      const token = board[i];
      if (!token) continue;
      const x = margin + ((i % N) + 0.5) * cell,
        y = margin + (((i / N) | 0) + 0.5) * cell,
        color = owner(token),
        num = numericValue(token);
      if (color === BLACK) blacks++;
      else whites++;
      cx.beginPath();
      cx.arc(x, y, cell * 0.32, 0, Math.PI * 2);
      cx.fillStyle = color === BLACK ? "#202020" : "#fffdf7";
      cx.fill();
      cx.lineWidth = 4;
      cx.strokeStyle = color === BLACK ? "#090909" : "#8b8173";
      cx.stroke();
      cx.fillStyle = color === BLACK ? "#fff" : "#242424";
      cx.font = `bold ${Math.floor(cell * 0.48)}px system-ui,sans-serif`;
      cx.textAlign = "center";
      cx.textBaseline = "middle";
      cx.fillText(num === -1 ? "−1" : num === 1 ? "+1" : "0", x, y + 2);
    }
    $("blackCount").textContent = blacks;
    $("whiteCount").textContent = whites;
    $("moveCount").textContent = moves;
    const opponent = other(turn);
    function role(player) {
      if (mode === "human") return player === human ? "あなた" : "AI";
      return "AI";
    }
    function setPreview(prefix, player) {
      const stone = $(prefix + "Stone"),
        playerEl = $(prefix + "Player"),
        roleEl = $(prefix + "Role"),
        card = $(prefix + "Card");
      stone.className = "next-stone " + (player === BLACK ? "black" : "white");
      stone.textContent = over
        ? "—"
        : valueFor(player, nextDigit[player - 1]) === -1
          ? "−1"
          : valueFor(player, nextDigit[player - 1]) === 1
            ? "+1"
            : "0";
      playerEl.textContent =
        (player === BLACK ? "黒" : "白") + "（" + role(player) + "）";
      roleEl.textContent = over
        ? "対局終了"
        : player === turn
          ? "今の手番"
          : "次の手番";
      card.classList.toggle("active", !over && player === turn);
    }
    setPreview("currentPreview", turn);
    setPreview("opponentPreview", opponent);
    $("turn").textContent = over
      ? "対局終了"
      : `${turn === BLACK ? "黒" : "白"}の番（次の数字：${valueFor(turn, nextDigit[turn - 1])}）`;
  }
  function msg(text) {
    $("msg").textContent = text;
  }
  function saveHistory() {
    history.push({
      board: board.slice(),
      turn,
      lastMover,
      moves,
      over,
      winner,
      nextDigit: nextDigit.slice(),
      seenPositions: new Set(seenPositions),
      lastEvent,
    });
  }
  function fullBoard() {
    for (let i = 0; i < CELLS; i++) if (board[i] === 0) return false;
    return true;
  }
  function playAction(cell) {
    if (over || cell < 0 || cell >= CELLS || board[cell] !== 0) return false;
    // 手番の交代を厳守する。現在の手番と直前に打ったプレイヤーが同じなら、着手を認めない。
    if (lastMover === turn) {
      msg("連続手は禁止です。相手の手番を待ってください。");
      return false;
    }
    saveHistory();
    const player = turn,
      phase = nextDigit[player - 1];
    board[cell] = tokenFor(player, phase);
    nextDigit[player - 1] = (phase + 1) % 3;
    moves++;
    // 着手1回につき、必ず1手番を消費する。
    // ゼロ和ラインの消去処理より先に相手へ手番を移し、消去による追加着手が発生しないようにする。
    lastMover = player;
    turn = other(player);
    const res = resolveLines(board, cell);
    if (res.winner) {
      winner = res.winner;
      over = true;
      lastEvent = `${res.winner === BLACK ? "黒" : "白"}の勝利（成立ラインの和：${res.sum}）`;
      msg(lastEvent);
    } else {
      if (res.cleared.length) {
        lastEvent = `和が0のラインを消去しました（${res.cleared.length}マス）。${res.keptPlacedStone ? "今回置いた石は残ります。" : ""}手番を交代しました`;
        msg(
          lastEvent + " 次は" + (turn === BLACK ? "黒" : "白") + "の番です。",
        );
      } else {
        lastEvent = "";
        msg(
          `${turn === BLACK ? "黒" : "白"}の番です（次の数字：${valueFor(turn, nextDigit[turn - 1])}）。`,
        );
      }
      if (fullBoard()) {
        over = true;
        winner = 0;
        msg("引き分け：25マスが埋まり、勝利ラインがありません。");
      } else {
        const sig = stateSignature(board, turn, nextDigit);
        if (seenPositions.has(sig)) {
          over = true;
          winner = 0;
          msg("引き分け：同じ盤面・手番・次の数字が再出現しました。");
        } else seenPositions.add(sig);
      }
    }
    draw();
    return true;
  }
  function newGame() {
    board = new Uint8Array(CELLS);
    turn = BLACK;
    lastMover = 0;
    moves = 0;
    over = false;
    winner = 0;
    history = [];
    nextDigit = [0, 2];
    seenPositions = new Set([stateSignature(board, turn, nextDigit)]);
    lastEvent = "";
    $("mode").textContent = mode === "human" ? "人間 vs AI" : "AI vs AI";
    draw();
    msg("黒の番です（次の数字：−1）。マスを選んでください。");
    if (mode === "self") setTimeout(aiMove, 100);
    else if (human === WHITE) setTimeout(aiMove, 100);
  }
  function aiMove() {
    if ((mode === "human" && turn === human) || over || running) return;
    const info = canonicalState(board, turn, nextDigit),
      cell = chooseAction(board, info, 0);
    if (cell >= 0 && playAction(cell) && mode === "self" && !over)
      setTimeout(aiMove, 100);
  }
  cv.addEventListener("pointerdown", (e) => {
    if (mode !== "human" || over || running || turn !== human) return;
    const rect = cv.getBoundingClientRect(),
      x = ((e.clientX - rect.left) * cv.width) / rect.width,
      y = ((e.clientY - rect.top) * cv.height) / rect.height,
      margin = 30,
      side = cv.width - margin * 2,
      cell = side / N;
    if (x < margin || x >= margin + side || y < margin || y >= margin + side)
      return;
    const c = Math.floor((x - margin) / cell),
      r = Math.floor((y - margin) / cell);
    if (c < 0 || c >= N || r < 0 || r >= N) return;
    const index = r * N + c;
    if (!playAction(index)) {
      msg("そのマスには置けません。空いているマスを選んでください。");
      return;
    }
    if (!over) setTimeout(aiMove, 120);
  });
  $("new").onclick = newGame;
  $("undo").onclick = () => {
    let h = history.pop();
    if (!h) return;
    function restore(s) {
      board = s.board;
      turn = s.turn;
      lastMover = s.lastMover || 0;
      moves = s.moves;
      over = s.over;
      winner = s.winner;
      nextDigit = s.nextDigit.slice();
      seenPositions = new Set(s.seenPositions);
      lastEvent = s.lastEvent;
    }
    restore(h);
    if (mode === "human" && turn !== human) {
      h = history.pop();
      if (h) restore(h);
    }
    draw();
    msg("手を戻しました");
  };
  $("humanColor").onchange = (e) => {
    human = +e.target.value;
    newGame();
  };
  $("modeBtn").onclick = () => {
    mode = mode === "human" ? "self" : "human";
    $("modeBtn").textContent =
      mode === "human" ? "AI同士に切替" : "人間対AIに切替";
    newGame();
  };
  function trainOne(eps) {
    const av = Number($("alpha").value),
      gv = Number($("gamma").value),
      alpha = Number.isFinite(av) ? Math.max(0, Math.min(1, av)) : 0.15,
      gamma = Number.isFinite(gv) ? Math.max(0, Math.min(1, gv)) : 0.95;
    let x = new Uint8Array(CELLS),
      p = games % 2 === 0 ? BLACK : WHITE,
      next = p === BLACK ? [0, 2] : [2, 0],
      trajectory = [],
      lastWinner = 0,
      ply = 0,
      lastMover = 0;
    const seen = new Set([stateSignature(x, p, next)]);
    while (true) {
      if (lastMover === p)
        throw new Error("連続手は禁止：自己対局の手番遷移に異常があります");
      const info = canonicalState(x, p, next);
      totalStateVisits++;
      const cell = chooseAction(x, info, eps);
      if (cell < 0) {
        lastWinner = 0;
        break;
      }
      const player = p,
        phase = next[player - 1];
      x[cell] = tokenFor(player, phase);
      next[player - 1] = (phase + 1) % 3;
      trajectory.push({
        s: info.key,
        a: TRANSFORM_MAPS[info.transform][cell],
        p: player,
        stabilizerMask: info.stabilizerMask,
      });
      ply++;
      lastMover = player;
      p = other(player);
      const res = resolveLines(x, cell);
      if (res.winner) {
        lastWinner = res.winner;
        break;
      }
      if (fullBoard()) {
        lastWinner = 0;
        break;
      }
      const sig = stateSignature(x, p, next);
      if (seen.has(sig)) {
        lastWinner = 0;
        break;
      }
      seen.add(sig);
    }
    for (let i = trajectory.length - 1; i >= 0; i--) {
      const t = trajectory[i],
        terminal = i === trajectory.length - 1,
        reward = terminal
          ? lastWinner === 0
            ? 0
            : t.p === lastWinner
              ? 1
              : -1
          : 0;
      let target = reward;
      if (!terminal) {
        const nextKey = trajectory[i + 1].s,
          nextState = decodeStateKey(nextKey, decodedBoard),
          count = fillLegal(decodedBoard, legalBuffer),
          nextQ = Q.get(nextKey);
        let maxQ = 0;
        if (nextQ && count) {
          maxQ = -Infinity;
          for (let j = 0; j < count; j++) {
            const q = nextQ[legalBuffer[j]];
            if (q > maxQ) maxQ = q;
          }
          if (maxQ === -Infinity) maxQ = 0;
        }
        target -= gamma * maxQ;
      }
      const q = Q.get(t.s);
      if (q) {
        const updated = q[t.a] + alpha * (target - q[t.a]);
        updateSymmetricActions(q, t.a, t.stabilizerMask, updated);
        dirty.add(t.s);
      }
    }
    games++;
    results.push(lastWinner === BLACK ? 1 : lastWinner === WHITE ? 0 : -1);
    if (results.length > 100) results.shift();
  }
  function formatTime(seconds) {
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
  function updateStats(done, elapsed, modeType, target) {
    const rate = done / Math.max(elapsed / 1000, 0.001);
    $("speed").textContent = rate.toFixed(1) + " 局/秒";
    $("elapsed").textContent = formatTime(elapsed / 1000);
    if (modeType === "episodes") {
      $("done").textContent =
        done.toLocaleString() + " / " + target.toLocaleString() + "局";
      $("prog").value = (100 * done) / target;
    } else {
      $("done").textContent = done.toLocaleString() + "局（連続学習）";
      $("prog").removeAttribute("value");
    }
    $("games").textContent = games.toLocaleString();
    $("states").textContent = Q.size.toLocaleString();
    $("qMemory").textContent =
      ((Q.size * ACTIONS * 4) / 1048576).toFixed(2) + " MiB";
    $("equivStates").textContent = equivalentStateCount.toLocaleString();
    $("compressionRate").textContent = equivalentStateCount
      ? ((1 - Q.size / equivalentStateCount) * 100).toFixed(1) + "%"
      : "—";
    $("stateVisits").textContent = totalStateVisits.toLocaleString();
    const n = results.length,
      bw = results.filter((v) => v === 1).length,
      ww = results.filter((v) => v === 0).length,
      dr = results.filter((v) => v === -1).length;
    $("blackRate").textContent = n ? ((bw / n) * 100).toFixed(1) + "%" : "—";
    $("whiteRate").textContent = n ? ((ww / n) * 100).toFixed(1) + "%" : "—";
    $("drawRate").textContent = n ? ((dr / n) * 100).toFixed(1) + "%" : "—";
  }
  function updatePersistentStats() {
    updateStats(0, 0, "manual", 0);
  }
  const DB_NAME =
      "black-white-any-complete-line-zero-clear-keep-placed-stone-5x5-d4-cyclic-minus1-0-plus1-v1",
    DB_VERSION = 1,
    STATE_STORE = "states",
    META_STORE = "meta";
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDBを利用できません"));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STATE_STORE))
          d.createObjectStore(STATE_STORE);
        if (!d.objectStoreNames.contains(META_STORE))
          d.createObjectStore(META_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("DB open error"));
    });
  }
  function saveToDatabase() {
    return new Promise((resolve, reject) => {
      if (!db) {
        reject(new Error("IndexedDBを利用できません"));
        return;
      }
      const tx = db.transaction([STATE_STORE, META_STORE], "readwrite"),
        store = tx.objectStore(STATE_STORE),
        meta = tx.objectStore(META_STORE);
      for (const k of dirty) {
        const v = Q.get(k);
        if (v) store.put(v, k);
      }
      meta.put(
        {
          version: 1,
          algorithm:
            "zero-sum-tabular-d4-5x5-both-minus1-0-plus1-cycle-starter-minus1-second-plus1-zero-line-clear-keep-placed-stone-v1",
          game: "black-white-any-complete-line-zero-clear-keep-placed-stone-5x5-cyclic-minus1-0-plus1",
          games,
          results,
          savedAt: Date.now(),
          stateCount: Q.size,
          equivalentStateCount,
          totalStateVisits,
        },
        "main",
      );
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error("DB save error"));
      tx.onabort = () => reject(tx.error || new Error("DB save aborted"));
    });
  }
  function loadFromDatabase() {
    return new Promise((resolve, reject) => {
      if (!db) {
        reject(new Error("IndexedDBを利用できません"));
        return;
      }
      Q.clear();
      dirty.clear();
      const tx = db.transaction([STATE_STORE, META_STORE], "readonly"),
        store = tx.objectStore(STATE_STORE),
        metaReq = tx.objectStore(META_STORE).get("main");
      let metaData = null;
      metaReq.onsuccess = () => (metaData = metaReq.result || null);
      metaReq.onerror = () =>
        reject(metaReq.error || new Error("Meta read error"));
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cur = cursorReq.result;
        if (cur) {
          Q.set(cur.key, cur.value);
          cur.continue();
        }
      };
      cursorReq.onerror = () =>
        reject(cursorReq.error || new Error("State read error"));
      tx.oncomplete = () => resolve(metaData);
      tx.onerror = () => reject(tx.error || new Error("DB read error"));
    });
  }
  async function saveCheckpoint(silent = false) {
    if (saveBusy) return false;
    saveBusy = true;
    try {
      if (!db) throw new Error("IndexedDBを利用できません");
      await saveToDatabase();
      dirty.clear();
      if (!silent)
        $("storageStatus").textContent =
          `保存しました（${Q.size.toLocaleString()}状態）`;
      return true;
    } catch (e) {
      $("storageStatus").textContent =
        "保存できません：" + (e && e.message ? e.message : "保存エラー");
      return false;
    } finally {
      saveBusy = false;
    }
  }
  function applyMeta(meta) {
    if (
      !meta ||
      meta.game !==
        "black-white-any-complete-line-zero-clear-keep-placed-stone-5x5-cyclic-minus1-0-plus1" ||
      meta.algorithm !==
        "zero-sum-tabular-d4-5x5-both-minus1-0-plus1-cycle-starter-minus1-second-plus1-zero-line-clear-keep-placed-stone-v1"
    )
      throw new Error("このゲーム形式のデータではありません");
    games = meta.games || 0;
    results = Array.isArray(meta.results) ? meta.results : [];
    equivalentStateCount = meta.equivalentStateCount || Q.size;
    totalStateVisits = meta.totalStateVisits || 0;
    updatePersistentStats();
  }
  async function initStorage() {
    try {
      db = await openDatabase();
      const meta = await loadFromDatabase();
      if (meta) {
        applyMeta(meta);
        $("storageStatus").textContent =
          `前回データを読み込みました（${Q.size.toLocaleString()}状態）`;
      } else
        $("storageStatus").textContent =
          "IndexedDB利用可能。新しいルール専用の保存領域です。1分ごとに差分保存します。";
    } catch (e) {
      db = null;
      $("storageStatus").textContent =
        "IndexedDBを利用できません。学習はできますがJSON書き出しでバックアップしてください。 (" +
        (e && e.message ? e.message : "") +
        ")";
    }
    storageReady = true;
    $("train").disabled = false;
  }
  $("train").disabled = true;
  $("trainMode").onchange = () => {
    const ep = $("trainMode").value === "episodes";
    $("episodes").disabled = !ep;
    $("modeHint").textContent = ep
      ? "指定した対局数に達すると終了します。"
      : "停止ボタンを押すまで学習を続けます。1分ごとに自動保存します。";
    if (!ep) $("prog").removeAttribute("value");
    else $("prog").value = 0;
  };
  $("trainMode").onchange();
  function lockControls(lock) {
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
    ])
      $(id).disabled = lock;
  }
  $("train").onclick = async () => {
    if (running || !storageReady) return;
    const type = $("trainMode").value,
      target =
        type === "episodes"
          ? Math.max(
              1,
              Math.min(100000000, Math.floor(+$("episodes").value || 1000000)),
            )
          : 0;
    if (type === "episodes") $("episodes").value = target;
    const ev = Number($("epsilon").value),
      eps = Number.isFinite(ev) ? Math.max(0, Math.min(1, ev)) : 0.2;
    running = true;
    $("train").disabled = true;
    $("stop").disabled = false;
    lockControls(true);
    const start = performance.now();
    let done = 0,
      lastSave = start,
      lastUI = start;
    const CHUNK = 500;
    while (running && (type === "manual" || done < target)) {
      for (let j = 0; j < CHUNK && running; j++) {
        if (type === "episodes" && done >= target) break;
        trainOne(eps);
        done++;
      }
      const now = performance.now();
      if (now - lastUI >= 500 || !running) {
        updateStats(done, now - start, type, target);
        lastUI = now;
      }
      if (now - lastSave >= 60000) {
        await saveCheckpoint(true);
        lastSave = performance.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const elapsed = performance.now() - start;
    updateStats(done, elapsed, type, target);
    running = false;
    $("train").disabled = false;
    $("stop").disabled = true;
    lockControls(false);
    $("trainMode").onchange();
    await saveCheckpoint(true);
    if (type === "episodes" && done >= target)
      msg("指定局数の学習が完了しました");
    else msg(`手動停止しました（${done.toLocaleString()}局）`);
  };
  $("stop").onclick = () => {
    running = false;
    $("stop").disabled = true;
    msg("停止処理中です。現在の処理単位の後に保存します…");
  };
  $("save").onclick = async () => {
    const ok = await saveCheckpoint();
    if (ok) msg("学習データを保存しました");
  };
  $("load").onclick = async () => {
    try {
      const meta = await loadFromDatabase();
      if (!meta) throw new Error("保存データがありません");
      applyMeta(meta);
      $("storageStatus").textContent =
        `読み込みました（${Q.size.toLocaleString()}状態）`;
      msg("学習データを読み込みました");
    } catch (e) {
      msg(e.message || "読み込みに失敗しました");
    }
  };
  $("export").onclick = () => {
    try {
      const payload = {
        version: 1,
        algorithm:
          "zero-sum-tabular-d4-5x5-both-minus1-0-plus1-cycle-starter-minus1-second-plus1-zero-line-clear-keep-placed-stone-v1",
        game: "black-white-any-complete-line-zero-clear-keep-placed-stone-5x5-cyclic-minus1-0-plus1",
        games,
        results,
        equivalentStateCount,
        totalStateVisits,
        q: [...Q].map(([k, v]) => [k, Array.from(v)]),
      };
      const blob = new Blob([JSON.stringify(payload)], {
          type: "application/json",
        }),
        url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download =
        "black-white-zero-line-clear-keep-placed-stone-cyclic-minus1-0-plus1-5x5-qlearning.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      msg("JSONを書き出しました");
    } catch (e) {
      msg("書き出しに失敗しました：" + (e.message || ""));
    }
  };
  $("reset").onclick = async () => {
    if (
      !confirm(
        "新しい5×5黒白ゼロ和ライン消去ゲームの学習データを初期化しますか？",
      )
    )
      return;
    Q.clear();
    dirty.clear();
    games = 0;
    results = [];
    equivalentStateCount = 0;
    totalStateVisits = 0;
    updatePersistentStats();
    try {
      if (db) {
        const tx = db.transaction([STATE_STORE, META_STORE], "readwrite");
        tx.objectStore(STATE_STORE).clear();
        tx.objectStore(META_STORE).delete("main");
        await new Promise((res, rej) => {
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error);
          tx.onabort = () => rej(tx.error);
        });
      }
    } catch (e) {
      $("storageStatus").textContent = "保存データを削除できませんでした。";
    }
    msg("学習データを初期化しました");
  };
  initStorage();
  newGame();
})();
