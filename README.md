# Musical Housie: player site

Host this folder on an https:// address (or localhost). Browsers only give camera
access on secure addresses, and both the QR scanner and the selfie need the camera.
Players do not need the address: they open the site and scan the game QR code
in the app, or type the 6-digit game code.

## Data
    Live_Game/name                      game name (shown as the welcome)
    Live_Game/players/<playerId>        name, photo, joinedAt, ticketIds/<ticketId>: true
    Live_Game/ticketRequests/<id>       playerId, count (1-3), requestedAt   (removed once served)
    Tickets/assigned/<ticketId>         code ("AB12"), cells[27] (-1 = blank),
                                        assigned: <playerId> | false,
                                        marks/<songIndex>: true, voided, createdAt
                                        Tickets are kept for good; never reused.

Taps are saved to the ticket's `marks`, so the admin sees them. A mark on a
called song shows green; a mark on a song not yet called shows red. The admin
clears all marks when the game starts.

## Photos
Each registration uploads two files to Firebase Storage:
    selfies/<gameCode>/<playerId>/original.<ext>   the camera's own full-size photo, exactly as taken
    selfies/<gameCode>/<playerId>/cropped.jpg    200 x 200 square
The links are kept on the player as `photoStorage`. The 200 x 200 data: picture
is also stored on the player for fast viewing.
Storage rules must let players write to `selfies/` and everyone read it.

## Aid
The admin can set `Live_Game/players/<id>/aided`. Unaided players see green for
every mark. Aided players also see red for wrong marks and faint yellow for
called songs they did not mark.
