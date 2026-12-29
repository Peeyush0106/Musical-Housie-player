# Musical Housie: player site

Host this folder on an https:// address (or localhost). Browsers only give camera
access on secure addresses, and both the QR scanner and the selfie need the camera.
Players do not need the address: they open the site and scan the game QR code
in the app, or type the 6-digit game code.

## Data
    Live_Game/name                      game name (shown as the welcome)
    Live_Game/players/<playerId>        name, photo, joinedAt, ticketIds/<ticketId>: true
    Live_Game/ticketRequests/<id>       playerId, count (1-3), requestedAt   (removed once served)
    Tickets/<ticketId>                  code ("AB12"), cells[27] (-1 = blank),
                                        assigned: <playerId> | false,
                                        marks/<songIndex>: true, voided, createdAt
                                        Tickets are kept for good; never reused.

Taps are saved to the ticket's `marks`, so the admin sees them. A mark on a
called song shows green; a mark on a song not yet called shows red. The admin
clears all marks when the game starts.
