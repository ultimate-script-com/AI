// 自己対局の学習ループと自動保存タイミング

export class TrainingController {
  constructor(learner, storage) {
    this.learner = learner;
    this.storage = storage;
    this.running = false;
  }

  stop() {
    this.running = false;
  }

  async start(options) {
    if (this.running) return null;

    const {
      mode = "manual",
      target = 0,
      alpha = 0.15,
      epsilon = 0.2,
      gamma = 0.95,
      onProgress = () => {},
      onSaveError = () => {},
    } = options;

    this.running = true;
    const startTime = performance.now();
    let completed = 0;
    let lastSave = startTime;
    let lastDisplay = startTime;
    // 画面が固まりにくいよう、1回の処理単位を小さくする。
    const CHUNK_SIZE = 100;
    const AUTOSAVE_INTERVAL_MS = 10_000;

    try {
      while (this.running && (mode === "manual" || completed < target)) {
        for (let index = 0; index < CHUNK_SIZE && this.running; index++) {
          if (mode === "episodes" && completed >= target) break;
          this.learner.trainOne(epsilon, alpha, gamma);
          completed++;
        }

        const now = performance.now();
        if (now - lastDisplay >= 500 || !this.running) {
          onProgress({ completed, elapsed: now - startTime, mode, target });
          lastDisplay = now;
        }

        if (now - lastSave >= AUTOSAVE_INTERVAL_MS) {
          try {
            await this.storage.save(this.learner);
          } catch (error) {
            onSaveError(error);
          }
          lastSave = performance.now();
        }

        // ブラウザに描画や停止ボタンの処理機会を渡す
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      this.running = false;
    }

    const elapsed = performance.now() - startTime;
    let saved = false;
    try {
      await this.storage.save(this.learner);
      saved = true;
    } catch (error) {
      onSaveError(error);
    }

    onProgress({ completed, elapsed, mode, target });
    return {
      completed,
      elapsed,
      reachedTarget: mode === "episodes" && completed >= target,
      saved,
    };
  }
}
