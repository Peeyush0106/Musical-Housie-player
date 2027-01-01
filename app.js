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
    early5: "Early 5", line1: "1st Line", line2: "2nd Line", line3: "3rd Line",
    full1: "Full House 1", full2: "Full House 2", full3: "Full House 3",
    laddu: "Laddu", corners: "Corners", star: "Star",
    breakfast: "King's town", lunch: "Beech ka Bandar", dinner: "Queen's town"
};

// Ticket positions (0-26) each prize needs. Mirrors the rules in the admin app's tickets.js.
// Shown in game order; Firebase stores keys alphabetically, so the order is fixed here
const PRIZE_ORDER = ["early5", "laddu", "corners", "star", "line1", "line2", "line3", "breakfast", "lunch", "dinner", "full1", "full2", "full3"];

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
    full1: (c) => songPos(c),
    full2: (c) => songPos(c),
    full3: (c) => songPos(c),
    laddu: (c) => [rowPos(c, 1)[2]],
    corners: (c) => ends(c, [0, 2]),
    star: (c) => [...ends(c, [0, 2]), rowPos(c, 1)[2]],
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

// one line per camera step, with the time, for debugging
function camLog(step, detail) {
    console.log(`[cam ${new Date().toISOString().slice(11, 23)}] ${step}`, detail === undefined ? "" : detail);
}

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
    camLog('openCamera: requesting', { facingMode });
    try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
    } catch (err) {
        camLog('openCamera: FAILED', { name: err.name, message: err.message });
        throw err;
    }
    const t = stream.getVideoTracks()[0];
    camLog('openCamera: got stream', { label: t && t.label, settings: t && t.getSettings() });
    return stream;
}

// While a clip is recording, its cameras stay on, so the clip keeps showing live video
let heldStreams = [];
const recordingNow = () => !!recorder && recorder.state !== "inactive";
function releaseHeldStreams() {
    heldStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    heldStreams = [];
}

function stopCamera() {
    camLog('stopCamera: stopping', { hadStream: !!stream, tracks: stream ? stream.getTracks().length : 0 });
    clearTimeout(scanTimer);
    if (stream && recordingNow()) heldStreams.push(stream);
    else if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    $("scanner").hidden = true;
    $("scan-stop").hidden = true;
    $("scan-button").hidden = false;
    if (!recordingNow()) $("scan-video").srcObject = null;
    $("selfie-video").hidden = true;
    if (!recordingNow()) $("selfie-video").srcObject = null;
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
        startRecording();
        setRecordSource(video);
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
                if (found && /^\d{6}$/.test(found.data.trim())) {
                    camLog('scanner: QR found', found.data.trim());
                    return tryCode(found.data.trim());
                }
            }
            scanTimer = setTimeout(look, 120);
        };
        camLog('scanner: started looking for a QR');
        look();
    }).catch((err) => {
        camLog('scanner: FAILED to start', { name: err && err.name, message: err && err.message });
        toJoin("Camera access was blocked. Allow the camera, or type the code instead.");
    });
}

/* ---------- selfie: the phone's front camera, with our own button ---------- */

const toBlob = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

// The original: the camera's own full-size still (ImageCapture), not resized and not re-compressed.
// Older browsers without ImageCapture get the full video frame at the highest JPEG quality.
async function takeOriginal(video) {
    const track = stream && stream.getVideoTracks()[0];
    camLog('takeOriginal: start', { hasTrack: !!track, hasImageCapture: !!window.ImageCapture });
    if (USE_STILL_PHOTO && track && window.ImageCapture) {
        try {
            const blob = await new ImageCapture(track).takePhoto();
            camLog('takeOriginal: ImageCapture', { bytes: blob && blob.size, type: blob && blob.type });
            if (blob && blob.size) return blob;
        } catch (e) { camLog('takeOriginal: ImageCapture FAILED, using video frame', { name: e.name, message: e.message }); }
    }
    camLog('takeOriginal: using video frame', { w: video.videoWidth, h: video.videoHeight });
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

/* ---------- test: one clip, from the QR scanner through 2s into registering ----------
   Frames are drawn to a canvas, so the clip keeps going when the camera changes. */
const VIDEO_BITRATE = 4000000;   // 4 Mbps: about 0.5 MB per second
const VIDEO_MAX_SECONDS = 30;
// false: the selfie is taken from the live video, so the recording never stutters at the shutter.
// true: the camera's still-photo mode is used instead (sharper, but it stalls the video).
const USE_STILL_PHOTO = false;
const REC_W = 720, REC_H = 1280;   // 720p portrait
let recorder = null;
let recordedChunks = [];
let clip = null;
let recordLimit = null;
let recCanvas = null;
let recTimer = null;
let recSource = null;      // the video element whose frames are being recorded now

function startRecording() {
    if (recorder && (recorder.state !== "inactive" || clip)) return;   // one clip only: a clip that has ended is never replaced
    if (!window.MediaRecorder) return camLog('recording: not supported');
    try {
        recCanvas = document.createElement("canvas");
        recCanvas.width = REC_W;
        recCanvas.height = REC_H;
        const ctx = recCanvas.getContext("2d");
        recTimer = setInterval(() => {
            const v = recSource;
            if (!v || !v.videoWidth) return;
            // fill the frame, cropping the edges, like the camera view
            const scale = Math.max(REC_W / v.videoWidth, REC_H / v.videoHeight);
            const w = v.videoWidth * scale, h = v.videoHeight * scale;
            ctx.drawImage(v, (REC_W - w) / 2, (REC_H - h) / 2, w, h);
        }, 1000 / 30);

        recordedChunks = [];
        const started = Date.now();
        const rec = new MediaRecorder(recCanvas.captureStream(30), { videoBitsPerSecond: VIDEO_BITRATE });
        rec.ondataavailable = (e) => { if (e.data.size) recordedChunks.push(e.data); };
        rec.done = new Promise((resolve) => {
            rec.onstop = () => {
                clearTimeout(recordLimit);
                clearInterval(recTimer);
                releaseHeldStreams();
                camLog('recording: stopped', { chunks: recordedChunks.length, bytes: recordedChunks.reduce((n, c) => n + c.size, 0) });
                if (recordedChunks.length) clip = { blob: new Blob(recordedChunks, { type: rec.mimeType || recordedChunks[0].type }), seconds: (Date.now() - started) / 1000 };
                resolve();
            };
        });
        rec.start(1000);
        recorder = rec;
        camLog('recording: started', { mimeType: rec.mimeType, bitrate: VIDEO_BITRATE });
        // the cap covers scanner and selfie together
        recordLimit = setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, VIDEO_MAX_SECONDS * 1000);
    } catch (e) {
        camLog('recording: FAILED', { name: e.name, message: e.message });
    }
}

// the camera changed (scanner -> selfie): keep recording, draw from the new video
function setRecordSource(videoEl) {
    recSource = videoEl;
    camLog('recording: source is now', videoEl.id);
}

function stopRecordingAfter(ms) {
    if (!recorder) return Promise.resolve();
    return new Promise((resolve) => {
        setTimeout(() => {
            camLog('recording: stopping after 2s into registering');
            if (recorder.state !== "inactive") recorder.stop();
            recorder.done.then(resolve);
        }, ms);
    });
}

async function saveVideo(playerId) {
    camLog('video: saving', clip ? { bytes: clip.blob.size, seconds: clip.seconds } : 'no clip');
    if (!clip) return null;
    try {
        const type = clip.blob.type || "video/webm";
        const path = `selfies/${code}/${playerId}/video.${type.includes("mp4") ? "mp4" : "webm"}`;
        camLog('video: uploading', { path });
        const snap = await firebase.storage().ref(path).put(clip.blob, { contentType: type });
        camLog('video: uploaded');
        return { path, url: await snap.ref.getDownloadURL(), bytes: clip.blob.size, seconds: clip.seconds };
    } catch (e) {
        camLog('video: upload FAILED', { name: e.name, message: e.message });
        return null;
    }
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
    camLog('captureShot: shutter pressed');
    flashScreen();
    shot = await makeShot(await takeOriginal(video));
    camLog('captureShot: photo ready', { originalBytes: shot.original.size, croppedBytes: shot.cropped.size });
    photo = shot.dataUrl;
    $("selfie-preview").src = photo;
    stopCamera();
}

// the front camera opens by itself once the QR is read and the registration screen shows
async function startSelfieCamera() {
    if (!canUseCamera()) return setRegisterMessage(NO_CAMERA);
    try {
        camLog('selfie: opening front camera automatically');
        const s = await openCamera("user");
        const video = $("selfie-video");
        video.srcObject = s;
        video.hidden = false;
        $("selfie-preview").hidden = true;
        $("selfie-empty").hidden = true;
        await video.play();
        startRecording();          // keeps the same clip going: the scanner's video ends here
        setRecordSource(video);    // the picture now comes from the front camera
        $("selfie-button").textContent = "📸 Take photo";
    } catch (e) {
        camLog('selfie: FAILED to open', { name: e.name, message: e.message });
        setRegisterMessage("Camera access was blocked. Allow the camera to take a selfie.");
    }
}

async function selfieButton() {
    if (stream) return captureShot();  // camera is open: this is the shutter
    if (!canUseCamera()) return setRegisterMessage(NO_CAMERA);
    return startSelfieCamera();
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
        startSelfieCamera();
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
    registeringCancel();
    next();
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
        const [photoStorage] = await Promise.all([savePhotos(playerId), stopRecordingAfter(2000)]);
        camLog('register: photos saved, saving video');
        const video = await saveVideo(playerId);
        camLog('register: done, entering game', { video: !!video });
        // the player and their ticket request are written together
        await game.update({
            [`players/${playerId}`]: { name, photo: shot.dataUrl, photoStorage, joinedAt: now, ...(video && { video }) },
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
    line1: "Every song in the top row.",
    line2: "Every song in the middle row.",
    line3: "Every song in the bottom row.",
    breakfast: "Every song in the first three columns.",
    lunch: "Every song in the middle three columns.",
    dinner: "Every song in the last three columns.",
    full1: "Every song on your ticket.",
    full2: "Every song on your ticket.",
    full3: "Every song on your ticket."
};

// A sample ticket just for the prize popup: 3 rows of 5 songs, like a real ticket
const SAMPLE_CELLS = (() => {
    const rows = [[0, 2, 4, 6, 8], [1, 3, 5, 7, 8], [0, 1, 3, 4, 6]];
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
        cell.addEventListener("animationend", () => { cell.classList.remove("flash"); cell.classList.add("hit"); }, { once: true });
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
