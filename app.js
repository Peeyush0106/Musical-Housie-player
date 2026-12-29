firebase.initializeApp({
    apiKey: "AIzaSyDgSfbeE4UZEH-ShEIo0AbTgXLThGwIiHs",
    authDomain: "musical-housie-7abe3.firebaseapp.com",
    projectId: "musical-housie-7abe3",
    storageBucket: "musical-housie-7abe3.firebasestorage.app",
    messagingSenderId: "603888794200",
    appId: "1:603888794200:web:c8d11285753e3d04e7682d"
});
const database = firebase.database();

const PRIZE_NAMES = {
    early5: "Early Five", line1: "1st Line", line2: "2nd Line", line3: "3rd Line", full: "Full House",
    laddu: "Laddu", corners: "Corners", star: "Star", king: "King's Corner", queen: "Queen's Corner",
    breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner"
};
const STORAGE_KEY = "musicalHousie";
const $ = (id) => document.getElementById(id);
const read = (path) => database.ref(path).once("value").then((s) => s.val());

let code = "";          // game being joined
let session = load();   // { code, playerId, marks: { ticketId: [songIndex] } }
let photo = "";
let stream = null;
let scanTimer = null;
let listeners = [];
let songs = [];

function load() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) { return null; }
}
function save() {
    try {
        if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
        else localStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* private browsing: the session lasts until reload */ }
}

function show(screen) {
    stopCamera();
    ["join-screen", "register-screen", "game-screen"].forEach((id) => ($(id).hidden = id !== screen));
    window.scrollTo(0, 0);
}

function toJoin(message) {
    $("join-message").textContent = message || "";
    show("join-screen");
}

/* ---------- camera ---------- */

// Live camera only works on https:// or localhost. Otherwise the phone's
// own camera is opened through a file input.
const canUseLiveCamera = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

async function openCamera(video, facingMode) {
    stopCamera();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
}

function stopCamera() {
    clearTimeout(scanTimer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    $("scan-video").hidden = $("selfie-video").hidden = $("scan-stop").hidden = true;
    $("scan-button").hidden = false;
    $("selfie-button").textContent = photo ? "Retake selfie" : "Take selfie";
}

function toCanvas(source, width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(source, 0, 0, width, height);
    return canvas;
}

function loadImage(file) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(img.src); resolve(img); };
        img.onerror = () => reject(new Error("That picture could not be read."));
        img.src = URL.createObjectURL(file);
    });
}

/* ---------- QR scanning ---------- */

function codeFrom(text) {
    try {
        const value = new URL(text).searchParams.get("code");
        if (/^\d{6}$/.test(value)) return value;
    } catch (e) { /* not a link */ }
    return /^\d{6}$/.test(text.trim()) ? text.trim() : null;
}

function decode(canvas) {
    const { width, height } = canvas;
    const pixels = canvas.getContext("2d").getImageData(0, 0, width, height);
    const found = jsQR(pixels.data, width, height);
    return found ? codeFrom(found.data) : null;
}

async function startScan() {
    if (!canUseLiveCamera()) return $("scan-file").click();
    const video = $("scan-video");
    try {
        await openCamera(video, "environment");
    } catch (e) {
        return $("scan-file").click();
    }
    $("scan-button").hidden = true;
    $("scan-stop").hidden = false;
    const tick = () => {
        if (!stream) return;
        const found = video.videoWidth && decode(toCanvas(video, video.videoWidth, video.videoHeight));
        if (found) return tryCode(found);
        scanTimer = setTimeout(tick, 200);
    };
    tick();
}

async function scanPicture(file) {
    try {
        const img = await loadImage(file);
        const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
        const found = decode(toCanvas(img, Math.round(img.width * scale), Math.round(img.height * scale)));
        if (found) tryCode(found);
        else toJoin("No game QR found. Try again closer, or type the code.");
    } catch (e) {
        toJoin(e.message);
    }
}

/* ---------- selfie ---------- */

// centre square, 200 x 200 JPEG (about 10 KB)
function setPhoto(source, width, height, mirror) {
    const size = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 200;
    const ctx = canvas.getContext("2d");
    if (mirror) { ctx.translate(200, 0); ctx.scale(-1, 1); }
    ctx.drawImage(source, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 200, 200);
    photo = canvas.toDataURL("image/jpeg", 0.7);
    $("selfie-preview").src = photo;
    $("selfie-preview").hidden = false;
    $("selfie-empty").hidden = true;
    stopCamera();
}

async function takeSelfie() {
    const video = $("selfie-video");
    if (stream) {       // second tap captures
        if (video.videoWidth) setPhoto(video, video.videoWidth, video.videoHeight, true);
        return;
    }
    if (!canUseLiveCamera()) return $("selfie-file").click();
    try {
        await openCamera(video, "user");
    } catch (e) {
        return $("selfie-file").click();
    }
    $("selfie-preview").hidden = $("selfie-empty").hidden = true;
    $("selfie-button").textContent = "Capture";
}

/* ---------- joining and registering ---------- */

async function tryCode(value) {
    stopCamera();
    $("join-message").textContent = "Checking the code…";
    try {
        const live = await read("Live_Game/code");
        if (live !== value) return toJoin("No live game has that code.");
        if (session && session.code === value &&
            await read(`Live_Game/players/${session.playerId}/name`)) {
            return enterGame();
        }
        code = value;
        $("register-code").textContent = code;
        show("register-screen");
    } catch (e) {
        console.error(e);
        toJoin("Could not reach the game. Check your connection.");
    }
}

async function register(event) {
    event.preventDefault();
    const name = $("name-input").value.trim();
    const message = $("register-message");
    if (!name) return (message.textContent = "Enter your name.");
    if (!photo) return (message.textContent = "Take a selfie first.");
    message.textContent = "";
    $("register-button").disabled = true;
    try {
        if (await read("Live_Game/code") !== code) return toJoin("That game has ended.");
        const game = database.ref("Live_Game");
        const playerId = game.child("players").push().key;
        const ticketId = game.child("tickets").push().key;
        const now = firebase.database.ServerValue.TIMESTAMP;
        // player and ticket request are written together
        await game.update({
            [`players/${playerId}`]: { name, photo, joinedAt: now, ticketIds: { [ticketId]: true } },
            [`ticketRequests/${ticketId}`]: { playerId, requestedAt: now }
        });
        session = { code, playerId, marks: {} };
        save();
        enterGame();
    } catch (e) {
        console.error(e);
        message.textContent = "Could not join. Please try again.";
    } finally {
        $("register-button").disabled = false;
    }
}

/* ---------- in the game ---------- */

function listen(path, callback) {
    const ref = database.ref(path);
    const handler = ref.on("value", (s) => callback(s.val()), (e) => console.error(e));
    const off = () => ref.off("value", handler);
    listeners.push(off);
    return off;
}

function leave(message) {
    listeners.forEach((off) => off());
    listeners = [];
    session = null;
    photo = "";
    save();
    $("selfie-preview").hidden = true;
    $("selfie-empty").hidden = false;
    $("tickets").replaceChildren();
    toJoin(message);
}

async function enterGame() {
    show("game-screen");
    $("me-code").textContent = session.code;
    if (!songs.length) {
        const value = (await read("Songs")) || [];
        songs = Array.isArray(value) ? value
            : Object.keys(value).sort((a, b) => a - b).map((k) => value[k]);
    }
    listeners.forEach((off) => off());
    listeners = [];
    const base = "Live_Game";
    const tickets = {};     // ticketId -> cells, or null while waiting
    const watching = {};    // ticketId -> unsubscribe

    listen(`${base}/code`, (live) => {
        if (session && live !== session.code) leave("The game has ended. Thanks for playing!");
    });
    listen(`${base}/status`, (status) => {
        $("game-message").textContent = status === "lobby" ? "Waiting for the host to start…" : "";
    });
    listen(`${base}/prizes`, (prizes) => {
        $("prizes").replaceChildren(...Object.keys(prizes || {}).map((id) => {
            const chip = document.createElement("span");
            chip.textContent = PRIZE_NAMES[id] || id;
            return chip;
        }));
    });
    listen(`${base}/players/${session.playerId}`, (player) => {
        if (!session) return;
        if (!player || !player.name) return leave("You were removed from the game.");
        $("me-name").textContent = player.name;
        $("me-photo").src = player.photo || "";
        const ids = Object.keys(player.ticketIds || {});
        Object.keys(watching).filter((id) => !ids.includes(id)).forEach((id) => {
            watching[id]();
            delete watching[id];
            delete tickets[id];
        });
        ids.filter((id) => !watching[id]).forEach((id) => {
            tickets[id] = null;
            watching[id] = listen(`${base}/tickets/${id}`, (ticket) => {
                tickets[id] = ticket ? ticket.cells : null;
                drawTickets(tickets);
            });
        });
        drawTickets(tickets);
    });
}

function drawTickets(tickets) {
    if (!session) return;
    const ready = Object.entries(tickets).filter(([, cells]) => cells);
    const status = $("me-status");
    status.textContent = ready.length ? "Ready" : "Receiving ticket…";
    status.classList.toggle("ready", ready.length > 0);
    $("ticket-help").hidden = !ready.length;

    $("tickets").replaceChildren(...ready.map(([id, cells]) => {
        const marks = new Set(session.marks[id] || []);
        const grid = document.createElement("div");
        grid.className = "ticket";
        cells.forEach((songIndex) => {
            const cell = document.createElement(songIndex < 0 ? "div" : "button");
            cell.className = "cell";
            if (songIndex < 0) {
                cell.classList.add("blank");
            } else {
                cell.textContent = songs[songIndex]?.name || "?";
                const paint = () => {
                    cell.classList.toggle("marked", marks.has(songIndex));
                    cell.setAttribute("aria-pressed", marks.has(songIndex));
                };
                cell.onclick = () => {
                    if (!marks.delete(songIndex)) marks.add(songIndex);
                    session.marks[id] = [...marks];
                    save();
                    paint();
                };
                paint();
            }
            grid.appendChild(cell);
        });
        return grid;
    }));
}

/* ---------- start ---------- */

$("scan-button").onclick = startScan;
$("scan-stop").onclick = stopCamera;
$("scan-file").onchange = (e) => {
    if (e.target.files[0]) scanPicture(e.target.files[0]);
    e.target.value = "";
};
$("code-form").onsubmit = (e) => {
    e.preventDefault();
    const value = $("code-input").value.trim();
    if (/^\d{6}$/.test(value)) tryCode(value);
    else $("join-message").textContent = "The code has 6 digits.";
};
$("selfie-button").onclick = takeSelfie;
$("selfie-file").onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
        const img = await loadImage(file);
        setPhoto(img, img.width, img.height, false);
    } catch (error) {
        $("register-message").textContent = error.message;
    }
};
$("register-form").onsubmit = register;

// a scanned link goes straight to registration; a refresh rejoins
const linkCode = codeFrom(location.href);
if (linkCode) tryCode(linkCode);
else if (session) tryCode(session.code);
else toJoin();
