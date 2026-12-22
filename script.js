(() => {
  "use strict";

  /* ---- ルール ----
   各マスは i^k。クリックで k が1増える。
   クリックしたマスを含む列の値の和が−i(実部0・虚部−1)になったら、クリックした側の勝ち。
   人間が常に先手。 */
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
  const CELL_LINES = Array.from({ length: 9 }, (_, c) =>
    LINES.filter((l) => l.includes(c)),
  );
  const REAL = [1, 0, -1, 0];
  const IMAG = [0, 1, 0, -1];

  // 指数 k は mod 4 だけが意味を持つので、判定側で & 3 をとる
  const lineSum = (T, k, l) => T[k[l[0]] & 3] + T[k[l[1]] & 3] + T[k[l[2]] & 3];
  // 状態 = 各マスの指数 mod 4 を2ビットずつ並べた整数(0〜2^18-1)
  const stateKey = (k) => {
    let s = 0;
    for (let i = 0; i < 9; i++) s |= (k[i] & 3) << (2 * i);
    return s;
  };
  // 揃った列を返す(なければ undefined)
  const winLine = (k, c) =>
    CELL_LINES[c].find(
      (l) => lineSum(REAL, k, l) === 0 && lineSum(IMAG, k, l) === -1,
    );

  /* ---- εGreedy 強化学習(自己対戦・メモリ上のみ。保存はしない) ----
   両者の目的が同じなので Q 表は1つを共有し、
   手番側の価値として Q(s,a) ← Q + α(r − max Q(s')) を更新する。 */
  const Q = new Float32Array((1 << 18) * 9);
  const EPISODES = 2560000,
    CHUNK = 10000,
    ALPHA = 0.2,
    MAX_STEPS = 60;

  const bestQ = (s) => {
    let m = -2;
    for (let a = 0; a < 9; a++) m = Math.max(m, Q[s * 9 + a]);
    return m;
  };
  function pick(s, eps) {
    if (Math.random() < eps) return (Math.random() * 9) | 0;
    const m = bestQ(s),
      c = [];
    for (let a = 0; a < 9; a++) if (Q[s * 9 + a] === m) c.push(a);
    return c[(Math.random() * c.length) | 0];
  }
  const sim = new Int8Array(9);
  function episode(eps) {
    sim.fill(0);
    for (let t = 0; t < MAX_STEPS; t++) {
      const s = stateKey(sim),
        a = pick(s, eps);
      sim[a]++;
      const win = winLine(sim, a);
      const target = win ? 1 : -bestQ(stateKey(sim));
      Q[s * 9 + a] += ALPHA * (target - Q[s * 9 + a]);
      if (win) break;
    }
  }
  function train(onProgress, done) {
    let n = 0;
    (function step() {
      const end = Math.min(n + CHUNK, EPISODES);
      for (; n < end; n++)
        episode(Math.max(0.05, 0.9 * (1 - n / (EPISODES * 0.8))));
      onProgress(n / EPISODES);
      if (n < EPISODES) setTimeout(step);
      else done();
    })();
  }

  /* ---- 画面 ---- */
  const boardEl = document.getElementById("board");
  const statusEl = document.getElementById("status");
  const cells = [];
  for (let i = 0; i < 9; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cell";
    b.innerHTML = '<span class="expr"></span>';
    b.addEventListener("click", () => play(i));
    boardEl.append(b);
    cells.push(b);
  }

  let k = new Array(9).fill(0),
    turn = "me",
    over = false,
    ready = false,
    lastCell = null, // 直近の1手のマス
    lastWho = null, // その手を打った側("me" か "ai")
    aiTimer;

  function render(win) {
    cells.forEach((b, i) => {
      b.querySelector(".expr").innerHTML = "<i>i</i><sup>" + k[i] + "</sup>";
      b.classList.toggle("last", i === lastCell);
      b.classList.toggle("win", !!(win && win.includes(i)));
      const marker =
        i !== lastCell
          ? ""
          : lastWho === "ai"
            ? "。相手が最後にクリックしたマス"
            : "。あなたが直前にクリックしたマス";
      b.setAttribute("aria-label", "i の" + k[i] + "乗" + marker);
    });
  }

  function init() {
    clearTimeout(aiTimer); // リセット前のAIの予約を取り消す
    k = new Array(9).fill(0);
    lastCell = null;
    lastWho = null;
    over = false;
    turn = "me";
    render(null);
    statusEl.textContent = "あなたの番です";
  }

  function move(c, who) {
    k[c]++;
    // 太枠は直近の1手だけにする
    lastCell = c;
    lastWho = who;
    const w = winLine(k, c);
    render(w);
    if (w) {
      over = true;
      statusEl.textContent = who === "me" ? "あなたの勝ちです" : "AIの勝ちです";
      return;
    }
    turn = who === "me" ? "ai" : "me";
    if (turn === "ai") aiMove();
    else statusEl.textContent = "あなたの番です";
  }

  function aiMove() {
    statusEl.textContent = "AIの番です";
    aiTimer = setTimeout(() => move(pick(stateKey(k), 0), "ai"), 550);
  }

  function play(i) {
    if (ready && !over && turn === "me") move(i, "me");
  }

  document.getElementById("reset").addEventListener("click", () => {
    if (ready) init();
  });

  /* ページを開くたびに学習してから開始(学習中は進み具合をステータス欄に出し、盤面は操作できない) */
  render(null);
  statusEl.textContent = "AIが学習中 0%";
  train(
    (p) => {
      statusEl.textContent = "AIが学習中 " + Math.round(p * 100) + "%";
    },
    () => {
      ready = true;
      init();
    },
  );
})();
