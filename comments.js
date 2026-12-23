import { initializeApp } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js";
import {
    getDatabase,
    ref,
    push,
    query,
    limitToLast,
    serverTimestamp,
    onValue,
    onChildAdded,
    onChildRemoved,
} from "https://www.gstatic.com/firebasejs/12.0.0/firebase-database.js";

// ▼ Firebaseコンソールに表示される値に置き換える
const firebaseConfig = {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    databaseURL: "https://YOUR_PROJECT-default-rtdb.firebaseio.com",
    projectId: "YOUR_PROJECT",
    appId: "YOUR_APP_ID",
};

const db = getDatabase(initializeApp(firebaseConfig));
const comments = ref(db, "comments");
const latest = query(comments, limitToLast(50)); // 表示は新しい50件

const $ = (id) => document.getElementById(id);
const nameInput = $("comment-name");
const textInput = $("comment-text");
const sendButton = $("comment-send");
const errorEl = $("comment-error");
const emptyEl = $("comment-empty");
const list = $("comment-list");
const items = new Map();
let connected = false;
let sending = false;

const updateButton = () => {
    sendButton.disabled = !connected || sending;
};

onValue(ref(db, ".info/connected"), (snap) => {
    connected = snap.val() === true;
    updateButton();
});

onValue(
    latest,
    (snap) => {
        emptyEl.textContent = snap.exists() ? "" : "まだ感想はありません。";
    },
    () => {
        emptyEl.textContent = "感想を読み込めませんでした。";
    },
);

// 新しい順に並べる(prevKey は1つ古いコメントのキー)
onChildAdded(latest, (snap, prevKey) => {
    const c = snap.val();
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "comment-meta";
    meta.textContent = `${c.name}　${new Date(c.time).toLocaleDateString("ja-JP")}`;
    const body = document.createElement("p");
    body.textContent = c.text; // textContentでHTMLの埋め込みを防ぐ
    li.append(meta, body);
    items.set(snap.key, li);
    const older = items.get(prevKey);
    if (older) older.before(li);
    else list.append(li);
});

// コンソールで削除したコメントは、開いている画面からも消す
onChildRemoved(latest, (snap) => {
    items.get(snap.key)?.remove();
    items.delete(snap.key);
});

$("comment-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = textInput.value.trim();
    if (!text || !connected || sending) return;
    sending = true;
    updateButton();
    errorEl.textContent = "";
    try {
        await push(comments, {
            name: nameInput.value.trim() || "名無し",
            text,
            time: serverTimestamp(),
        });
        textInput.value = "";
    } catch (err) {
        console.error(err);
        errorEl.textContent =
            "投稿できませんでした。時間をおいて、もう一度お試しください。";
    } finally {
        sending = false;
        updateButton();
    }
});
