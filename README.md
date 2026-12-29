# Musical Housie: player site

Serve this folder as its own site (default in the admin app: 192.168.0.99:5501).
Run the admin patch (`patch_admin.py`) too, and keep the admin page open:
it is what creates the tickets.

## Camera
Over plain `http://` on a network address, browsers block the live camera, so
"Scan" and "Take selfie" open the phone's camera app to take a picture instead.
Over `https://` the live in-page camera is used.

## Data in /Live_Game
    players/<playerId>        name, photo, joinedAt, ticketIds/<ticketId>: true
    ticketRequests/<ticketId> playerId, requestedAt      (removed once served)
    tickets/<ticketId>        playerId, cells[27], createdAt   (-1 = blank)

Taps on a ticket are saved on the player's phone only.
