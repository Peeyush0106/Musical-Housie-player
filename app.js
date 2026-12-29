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
let photo = "";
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

function setPhoto(source, width, height) {
    const size = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 200;
    const ctx = canvas.getContext("2d");
    // mirrored, so the saved picture matches the mirrored preview
    ctx.translate(200, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, (width - size) / 2, (height - size) / 2, size, size, 0, 0, 200, 200);
    photo = canvas.toDataURL("image/jpeg", 0.7);
    $("selfie-preview").src = photo;
    stopCamera();
}

async function selfieButton() {
    if (stream) {                      // camera is open: this is the shutter
        const video = $("selfie-video");
        if (video.videoWidth) setPhoto(video, video.videoWidth, video.videoHeight);
        return;
    }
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

async function register(event) {
    event.preventDefault();
    const name = $("name-input").value.trim();
    const message = $("register-message");
    const picked = document.querySelector('input[name="count"]:checked');
    const count = Math.min(MAX_TICKETS, Math.max(1, Number(picked && picked.value) || 1));
    if (!name) return (message.textContent = "Enter your name.");
    if (!photo) return (message.textContent = "Take a selfie first.");
    message.textContent = "";
    $("register-button").disabled = true;
    try {
        if (await read("Live_Game/code") !== code) return toJoin("That game has ended.");
        const game = database.ref("Live_Game");
        const playerId = game.child("players").push().key;
        const requestId = game.child("ticketRequests").push().key;
        const now = firebase.database.ServerValue.TIMESTAMP;
        // the player and their ticket request are written together
        await game.update({
            [`players/${playerId}`]: { name, photo, joinedAt: now },
            [`ticketRequests/${requestId}`]: { playerId, count, requestedAt: now }
        });
        session = { code, playerId };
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
        $("prizes").replaceChildren(...Object.keys(prizes || {}).filter((id) => PRIZE_CELLS[id]).map((id) => {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "prize";
            chip.textContent = PRIZE_NAMES[id];
            chip.onclick = () => flashPrize(id);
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
            delete ticketData[id];
        });
        ids.filter((id) => !watching[id]).forEach((id) => {
            watching[id] = listen(`Tickets/${id}`, (ticket) => {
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

function ticketCard(id, ticket, number, called) {
    const marks = new Set(Object.keys(ticket.marks || {}).filter((k) => ticket.marks[k]).map(Number));
    const wrap = el("section", "ticket-wrap");
    wrap.dataset.id = id;
    const head = el("div", "ticket-head");
    head.append(el("span", "", `Ticket ${number}`), el("span", "code", ticket.code));
    const scroll = el("div", "ticket-scroll");
    const grid = el("div", "ticket");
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
        if (marked) cell.classList.add(called.has(songIndex) ? "marked" : "wrong");
        cell.setAttribute("aria-pressed", marked);
        cell.onclick = () => {
            // saved to the ticket, so the admin sees the same marks
            database.ref(`Tickets/${id}/marks/${songIndex}`).set(marked ? null : true).catch((e) => console.error(e));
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
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Scroll to the first ticket and flash the songs this prize needs, three times
function flashPrize(prizeId) {
    const first = $("tickets").querySelector(".ticket-wrap");
    const ticket = first && ticketData[first.dataset.id];
    if (!ticket) return;
    const cells = first.querySelectorAll(".ticket > *");
    const positions = PRIZE_CELLS[prizeId](ticket.cells);
    first.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => positions.forEach((p) => {
        const cell = cells[p];
        if (!cell) return;
        cell.classList.remove("flash");
        void cell.offsetWidth;     // restart the animation if it is already running
        cell.classList.add("flash");
        cell.addEventListener("animationend", () => cell.classList.remove("flash"), { once: true });
    }), 500);
}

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
