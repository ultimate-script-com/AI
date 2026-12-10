// IndexedDBへの保存・読み込み

const DATABASE_NAME = "zero-line-3x3-no-symmetry-triangle-minus1-0-plus1-0-v1";
const DATABASE_VERSION = 1;
const STATE_STORE = "qstates";
const META_STORE = "metadata";
const GAME_ID = "zero-line-3x3-no-symmetry-triangle-minus1-0-plus1-0";

export class LearningStorage {
  constructor() {
    this.database = null;
  }

  async open() {
    if (!("indexedDB" in window)) {
      throw new Error("このブラウザではIndexedDBを利用できません。");
    }

    this.database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STATE_STORE))
          database.createObjectStore(STATE_STORE);
        if (!database.objectStoreNames.contains(META_STORE))
          database.createObjectStore(META_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error("保存領域を開けませんでした。"));
    });

    return true;
  }

  async save(learner) {
    if (!this.database) throw new Error("IndexedDBを利用できません。");

    const transaction = this.database.transaction(
      [STATE_STORE, META_STORE],
      "readwrite",
    );
    const states = transaction.objectStore(STATE_STORE);
    const metadata = transaction.objectStore(META_STORE);

    for (const key of learner.dirtyStates) {
      const values = learner.qTable.get(key);
      if (values) states.put(values, key);
    }
    metadata.put(learner.getMetadata(), "main");

    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () =>
        reject(transaction.error || new Error("保存に失敗しました。"));
      transaction.onabort = () =>
        reject(transaction.error || new Error("保存が中断されました。"));
    });

    learner.markSaved();
    return true;
  }

  async load() {
    if (!this.database) throw new Error("IndexedDBを利用できません。");

    return new Promise((resolve, reject) => {
      const transaction = this.database.transaction(
        [STATE_STORE, META_STORE],
        "readonly",
      );
      const states = transaction.objectStore(STATE_STORE);
      const metadataRequest = transaction.objectStore(META_STORE).get("main");
      const cursorRequest = states.openCursor();
      const records = [];
      let metadata = null;

      metadataRequest.onsuccess = () => {
        metadata = metadataRequest.result || null;
      };
      metadataRequest.onerror = () =>
        reject(
          metadataRequest.error ||
            new Error("学習情報を読み込めませんでした。"),
        );

      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) {
          records.push([cursor.key, cursor.value]);
          cursor.continue();
        }
      };
      cursorRequest.onerror = () =>
        reject(
          cursorRequest.error || new Error("Q状態を読み込めませんでした。"),
        );

      transaction.oncomplete = () => {
        if (metadata && metadata.game !== GAME_ID) {
          reject(new Error("保存データのゲーム形式が一致しません。"));
          return;
        }
        resolve({ metadata, records });
      };
      transaction.onerror = () =>
        reject(transaction.error || new Error("読み込みに失敗しました。"));
    });
  }

  async reset() {
    if (!this.database) throw new Error("IndexedDBを利用できません。");

    const transaction = this.database.transaction(
      [STATE_STORE, META_STORE],
      "readwrite",
    );
    transaction.objectStore(STATE_STORE).clear();
    transaction.objectStore(META_STORE).delete("main");

    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () =>
        reject(transaction.error || new Error("初期化に失敗しました。"));
      transaction.onabort = () =>
        reject(transaction.error || new Error("初期化が中断されました。"));
    });
  }
}
