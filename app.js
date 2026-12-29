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

// Ticket positions (0-26) each prize needs. Mirrors the rules in the admin app's tickets.js.
// Shown in game order; Firebase stores keys alphabetically, so the order is fixed here
const PRIZE_ORDER = ["early5", "laddu", "corners", "star", "king", "queen", "line1", "line2", "line3", "breakfast", "lunch", "dinner", "full"];

const rowPos = (cells, r) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((c) => r * 9 + c).filter((i) => cells[i] >= 0);
const songPos = (cells) => cells.map((n, i) => i).filter((i) => cells[i] >= 0);
const ends = (cells, rows) => rows.flatMap((r) => {
    const p = rowPos(cells, r);
    return p.length ? [p[0], p[p.length - 1]] : [];
});
const columns = (cells, from, to) => songPos(cells).filter((i) => i % 9 >= from && i % 9 <= to);
const PRIZE_CELLS = {
    early5: (c) => songPos(c).slice(0, 5),
    line1: (c) => rowPos(c, 0),
    line2: (c) => rowPos(c, 1),
    line3: (c) => rowPos(c, 2),
    full: (c) => songPos(c),
    laddu: (c) => [rowPos(c, 1)[2]],
    corners: (c) => ends(c, [0, 2]),
    star: (c) => [...ends(c, [0, 2]), rowPos(c, 1)[2]],
    king: (c) => [0, 1, 2].map((r) => rowPos(c, r)[0]),
    queen: (c) => [0, 1, 2].map((r) => rowPos(c, r).at(-1)),
    breakfast: (c) => columns(c, 0, 2),
    lunch: (c) => columns(c, 3, 5),
    dinner: (c) => columns(c, 6, 8)
};

const MAX_TICKETS = 3;
const STORAGE_KEY = "musicalHousie";
const $ = (id) => document.getElementById(id);
const read = (path) => database.ref(path).once("value").then((s) => s.val());

let code = "";             // game being joined
let gameName = "";
let session = load();      // { code, playerId }
let photo = "";          // data: picture shown and stored with the player
let shot = null;           // { dataUrl, original, cropped } from the last capture
let aided = false;         // the admin has aided this player
let stream = null;         // the camera, for scanning or the selfie
let scanTimer = null;
let listeners = [];
let songs = [];
let game = { called: [] }; // called songs, from /Live_Game
let ticketData = {};       // ticketId -> { code, cells, marks } from /Tickets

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

// Browsers only give camera access on https:// or localhost
const canUseCamera = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
const NO_CAMERA = "The camera needs a secure (https) connection.";

async function openCamera(facingMode) {
    stopCamera();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
    return stream;
}

function stopCamera() {
    clearTimeout(scanTimer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    $("scanner").hidden = true;
    $("scan-stop").hidden = true;
    $("scan-button").hidden = false;
    $("scan-video").srcObject = null;
    $("selfie-video").hidden = true;
    $("selfie-video").srcObject = null;
    $("selfie-button").textContent = photo ? "Retake selfie" : "Open camera";
    if (photo) $("selfie-preview").hidden = false;
    else $("selfie-empty").hidden = false;
}

/* ---------- QR scanning: runs until a code is found ---------- */

function startScan() {
    if (!canUseCamera()) return toJoin(NO_CAMERA + " You can type the code instead.");
    openCamera("environment").then(async (s) => {
        const video = $("scan-video");
        video.srcObject = s;
        await video.play();
        $("scanner").hidden = false;
        $("scan-stop").hidden = false;
        $("scan-button").hidden = true;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const look = () => {
            if (!stream) return;
            if (video.videoWidth) {
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                ctx.drawImage(video, 0, 0);
                const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const found = jsQR(pixels.data, pixels.width, pixels.height);
                // only the 6-digit game code counts; anything else is ignored
                if (found && /^\d{6}$/.test(found.data.trim())) return tryCode(found.data.trim());
            }
            scanTimer = setTimeout(look, 120);
        };
        look();
    }).catch(() => toJoin("Camera access was blocked. Allow the camera, or type the code instead."));
}

/* ---------- selfie: the phone's front camera, with our own button ---------- */

const toBlob = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

// The original: the camera's own full-size still (ImageCapture), not resized and not re-compressed.
// Older browsers without ImageCapture get the full video frame at the highest JPEG quality.
async function takeOriginal(video) {
    const track = stream && stream.getVideoTracks()[0];
    if (track && window.ImageCapture) {
        try {
            const blob = await new ImageCapture(track).takePhoto();
            if (blob && blob.size) return blob;
        } catch (e) { /* fall through to the video frame */ }
    }
    const full = document.createElement("canvas");
    full.width = video.videoWidth;
    full.height = video.videoHeight;
    full.getContext("2d").drawImage(video, 0, 0);
    return toBlob(full, 1);
}

// The original is kept exactly as taken. A mirrored 200 x 200 square is made for viewing.
async function makeShot(original) {
    const bitmap = await createImageBitmap(original);
    const w = bitmap.width, h = bitmap.height, size = Math.min(w, h);
    const square = document.createElement("canvas");
    square.width = square.height = 200;
    const ctx = square.getContext("2d");
    ctx.translate(200, 0);       // mirrored, so the saved picture matches the preview
    ctx.scale(-1, 1);
    ctx.drawImage(bitmap, (w - size) / 2, (h - size) / 2, size, size, 0, 0, 200, 200);
    bitmap.close && bitmap.close();
    const cropped = await toBlob(square, 0.85);
    return { original, cropped, dataUrl: square.toDataURL("image/jpeg", 0.8) };
}

// White flash that flickers once, to show the picture was taken
function flashScreen() {
    const flash = $("flash");
    flash.classList.remove("go");
    void flash.offsetWidth;
    flash.classList.add("go");
}

async function captureShot() {
    const video = $("selfie-video");
    if (!video.videoWidth) return;
    flashScreen();
    shot = await makeShot(await takeOriginal(video));
    photo = shot.dataUrl;
    $("selfie-preview").src = photo;
    stopCamera();
}

async function selfieButton() {
    if (stream) return captureShot();  // camera is open: this is the shutter
    if (!canUseCamera()) return setRegisterMessage(NO_CAMERA);
    try {
        const s = await openCamera("user");
        const video = $("selfie-video");
        video.srcObject = s;
        video.hidden = false;
        $("selfie-preview").hidden = true;
        $("selfie-empty").hidden = true;
        await video.play();
        $("selfie-button").textContent = "📸 Take photo";
    } catch (e) {
        setRegisterMessage("Camera access was blocked. Allow the camera to take a selfie.");
    }
}

function setRegisterMessage(text) {
    $("register-message").textContent = text;
}

/* ---------- joining and registering ---------- */

async function tryCode(value) {
    stopCamera();
    $("join-message").textContent = "Checking the code…";
    try {
        const live = await read("Live_Game/code");
        if (live !== value) return toJoin("No live game has that code.");
        if (session && session.code === value && await read(`Live_Game/players/${session.playerId}/name`)) {
            return enterGame();
        }
        code = value;
        gameName = (await read("Live_Game/name")) || "Musical Housie";
        $("welcome").textContent = `Welcome to ${gameName}`;
        show("register-screen");
    } catch (e) {
        console.error(e);
        toJoin("Could not reach the game. Check your connection.");
    }
}

// The full-screen "Registering…" flash: steady until the save is done, then one swell into the game
const registering = $("registering");
function registeringStart() {
    registering.classList.remove("finish");
    registering.classList.add("hold");
    registering.hidden = false;
}
function registeringCancel() {
    registering.classList.remove("hold", "finish");
    registering.hidden = true;
}
function registeringDone(next) {
    registering.classList.remove("hold");
    registering.classList.add("finish");
    registering.addEventListener("animationend", function onSwell(e) {
        if (e.animationName !== "swell") return;
        registering.removeEventListener("animationend", onSwell);
        registeringCancel();
        next();
    });
}

async function register(event) {
    event.preventDefault();
    const name = $("name-input").value.trim();
    const message = $("register-message");
    const picked = document.querySelector('input[name="count"]:checked');
    const count = Math.min(MAX_TICKETS, Math.max(1, Number(picked && picked.value) || 1));
    if (!name) return (message.textContent = "Enter your name.");
    if (!shot) return (message.textContent = "Take a selfie first.");
    message.textContent = "";
    $("register-button").disabled = true;
    registeringStart();
    try {
        if (await read("Live_Game/code") !== code) {
            registeringCancel();
            return toJoin("That game has ended.");
        }
        const game = database.ref("Live_Game");
        const playerId = game.child("players").push().key;
        const requestId = game.child("ticketRequests").push().key;
        const now = firebase.database.ServerValue.TIMESTAMP;
        const photoStorage = await savePhotos(playerId);
        // the player and their ticket request are written together
        await game.update({
            [`players/${playerId}`]: { name, photo: shot.dataUrl, photoStorage, joinedAt: now },
            [`ticketRequests/${requestId}`]: { playerId, count, requestedAt: now }
        });
        session = { code, playerId };
        save();
        registeringDone(enterGame);
    } catch (e) {
        console.error(e);
        registeringCancel();
        message.textContent = e.photoError
            ? "Could not save your photo. Please try again."
            : "Could not join. Please try again.";
    } finally {
        $("register-button").disabled = false;
    }
}

// Original and cropped pictures go to Firebase Storage; the viewing copy stays in the database
async function savePhotos(playerId) {
    const folder = `selfies/${code}/${playerId}`;
    const put = async (name, blob) => {
        const type = blob.type || "image/jpeg";
        const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
        const path = `${folder}/${name}.${ext}`;
        const snap = await firebase.storage().ref(path).put(blob, { contentType: type });
        return { path, url: await snap.ref.getDownloadURL() };
    };
    try {
        const [original, cropped] = await Promise.all([
            put("original", shot.original),
            put("cropped", shot.cropped)
        ]);
        return {
            originalPath: original.path, originalUrl: original.url,
            croppedPath: cropped.path, croppedUrl: cropped.url
        };
    } catch (e) {
        e.photoError = true;
        throw e;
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
    registeringCancel();
    listeners.forEach((off) => off());
    listeners = [];
    session = null;
    photo = "";
    shot = null;
    aided = false;
    ticketData = {};
    save();
    $("selfie-preview").hidden = true;
    $("selfie-empty").hidden = false;
    $("tickets").replaceChildren();
    toJoin(message);
}

async function enterGame() {
    show("game-screen");
    $("me-code").textContent = "";
    if (!songs.length) {
        const value = (await read("Songs")) || [];
        songs = Array.isArray(value) ? value
            : Object.keys(value).sort((a, b) => a - b).map((k) => value[k]);
    }
    listeners.forEach((off) => off());
    listeners = [];
    const base = "Live_Game";
    const watching = {};    // ticketId -> unsubscribe
    ticketData = {};

    listen(`${base}/code`, (live) => {
        if (session && live !== session.code) leave("The game has ended. Thanks for playing!");
        else $("me-code").textContent = live || "";
    });
    listen(`${base}/name`, (name) => { $("game-title").textContent = name || ""; });
    listen(`${base}/status`, (status) => {
        $("game-message").textContent = status === "lobby" ? "Waiting for the host to start…" : "";
    });
    listen(`${base}/rigidSongOrder`, (order) => { game.order = order || []; drawTickets(); });
    listen(`${base}/rigidCurrentSongIndex`, (index) => { game.index = index ?? -1; drawTickets(); });
    listen(`${base}/prizes`, (prizes) => {
        const ids = Object.keys(prizes || {}).filter((id) => PRIZE_CELLS[id])
            .sort((a, b) => PRIZE_ORDER.indexOf(a) - PRIZE_ORDER.indexOf(b));
        $("prizes").replaceChildren(...ids.map((id) => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "prize";
            chip.textContent = PRIZE_NAMES[id];
            chip.onclick = () => openPrize(id);
            return chip;
        }));
    });
    listen(`${base}/players/${session.playerId}`, (player) => {
        if (!session) return;
        if (!player || !player.name) return leave("You were removed from the game.");
        $("me-name").textContent = player.name;
        $("me-photo").src = player.photo || "";
        aided = !!player.aided;
        const ids = Object.keys(player.ticketIds || {});
        Object.keys(watching).filter((id) => !ids.includes(id)).forEach((id) => {
            watching[id]();
            delete watching[id];
            delete ticketData[id];
        });
        ids.filter((id) => !watching[id]).forEach((id) => {
            watching[id] = listen(`Tickets/assigned/${id}`, (ticket) => {
                if (ticket && ticket.cells && !ticket.voided) ticketData[id] = ticket;
                else delete ticketData[id];
                drawTickets();
            });
        });
        drawTickets();
    });
}

// songs called so far, from the game's song order
const calledSet = () => new Set((game.order || []).slice(0, (game.index ?? -1) + 1));

// a ticket is shaded as claimed once it has claimed any prize but Laddu
function ticketDisabled(ticket) {
    return Object.entries(ticket.won || {}).some(([id, w]) => id !== "laddu" && w && w.outcome === "claimed");
}

function ticketCard(id, ticket, number, called) {
    const marks = new Set(Object.keys(ticket.marks || {}).filter((k) => ticket.marks[k]).map(Number));
    const wrap = el("section", "ticket-wrap");
    wrap.dataset.id = id;
    const head = el("div", "ticket-head");
    head.append(el("span", "", `Ticket ${number}`), el("span", "code", ticket.code));
    const scroll = el("div", "ticket-scroll");
    const grid = el("div", "ticket" + (ticketDisabled(ticket) ? " claimed" : ""));
    ticket.cells.forEach((songIndex) => {
        if (songIndex < 0) {
            grid.append(el("div", "cell blank", ticket.code));
            return;
        }
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "cell";
        cell.textContent = songs[songIndex]?.name || "?";
        const marked = marks.has(songIndex);
        const isCalled = called.has(songIndex);
        // unaided players only ever see green; aided players see wrong and missed songs too
        if (marked) cell.classList.add(!aided || isCalled ? "marked" : "wrong");
        else if (aided && isCalled) cell.classList.add("missed");
        cell.setAttribute("aria-pressed", marked);
        cell.onclick = () => {
            // saved to the ticket, so the admin sees the same marks
            database.ref(`Tickets/assigned/${id}/marks/${songIndex}`).set(marked ? null : true).catch((e) => console.error(e));
        };
        grid.append(cell);
    });
    scroll.append(grid);
    wrap.append(head, scroll);
    return wrap;
}

function drawTickets() {
    if (!session) return;
    const called = calledSet();
    const ready = Object.entries(ticketData)
        .sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    const status = $("me-status");
    status.textContent = ready.length ? "Ready" : "Receiving ticket…";
    status.classList.toggle("ready", ready.length > 0);
    $("ticket-help").hidden = !ready.length;
    $("tickets").replaceChildren(...ready.map(([id, ticket], i) => ticketCard(id, ticket, i + 1, called)));
    fitCells();
}

// Every song name gets the biggest size that fits its own tile, so long names shrink and short ones grow
function fitCell(cell) {
    let low = 8, high = 18;     // never bigger than 18px, so every tile looks balanced
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        cell.style.fontSize = mid + "px";
        if (cell.scrollWidth <= cell.clientWidth && cell.scrollHeight <= cell.clientHeight) low = mid;
        else high = mid - 1;
    }
    cell.style.fontSize = low + "px";
}

function fitCells() {
    requestAnimationFrame(() => {
        document.querySelectorAll(".ticket .cell:not(.blank)").forEach(fitCell);
    });
}
window.addEventListener("resize", fitCells);
window.addEventListener("orientationchange", fitCells);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Scroll to the last ticket and flash the songs this prize needs, three times
// Plain-language reminders for each prize, shown with the sample ticket
const PRIZE_INFO = {
    early5: "Mark any 5 songs on your ticket.",
    laddu: "The middle song of the middle row.",
    corners: "The first and last song of the top row, and of the bottom row.",
    star: "The four corners, plus the middle song of the middle row.",
    king: "The first song of each of the three rows.",
    queen: "The last song of each of the three rows.",
    line1: "Every song in the top row.",
    line2: "Every song in the middle row.",
    line3: "Every song in the bottom row.",
    breakfast: "Every song in the first three columns.",
    lunch: "Every song in the middle three columns.",
    dinner: "Every song in the last three columns.",
    full: "Every song on your ticket."
};

// A sample ticket just for the prize popup: 3 rows of 5 songs, like a real ticket
const SAMPLE_CELLS = (() => {
    const rows = [[0, 2, 4, 6, 8], [1, 3, 4, 6, 7], [0, 1, 5, 7, 8]];
    const cells = new Array(27).fill(-1);
    let n = 0;
    rows.forEach((cols, r) => cols.forEach((c) => (cells[r * 9 + c] = n++)));
    return cells;
})();

function openPrize(prizeId) {
    const grid = $("prize-ticket");
    grid.replaceChildren(...SAMPLE_CELLS.map((n) => {
        const cell = document.createElement("div");
        cell.className = n < 0 ? "cell blank" : "cell";
        if (n >= 0) cell.textContent = "♪";
        return cell;
    }));
    $("prize-title").textContent = PRIZE_NAMES[prizeId];
    $("prize-info").textContent = PRIZE_INFO[prizeId] || "";
    $("prize-pop").hidden = false;
    const hits = PRIZE_CELLS[prizeId](SAMPLE_CELLS);
    setTimeout(() => hits.forEach((p) => {
        const cell = grid.children[p];
        if (!cell) return;
        cell.classList.add("flash");
        cell.addEventListener("animationend", () => cell.classList.remove("flash"), { once: true });
    }), 250);
}

function closePrize() {
    $("prize-pop").hidden = true;
}
$("prize-pop").addEventListener("click", (e) => {
    if (e.target.id === "prize-pop" || e.target.closest("[data-close]")) closePrize();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePrize(); });

/* ---------- start ---------- */

$("scan-button").onclick = startScan;
$("scan-stop").onclick = () => toJoin("");
$("code-form").onsubmit = (e) => {
    e.preventDefault();
    const value = $("code-input").value.trim();
    if (/^\d{6}$/.test(value)) tryCode(value);
    else $("join-message").textContent = "The code has 6 digits.";
};
$("selfie-button").onclick = selfieButton;
$("register-form").onsubmit = register;

// A refresh rejoins the game; a new visit starts at the scanner
if (session) tryCode(session.code);
else toJoin("");
