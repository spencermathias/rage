# RAGE3

RAGE3 runs as a standalone Express and Socket.IO game server.

## Run

```sh
npm install
npm start
```

The server listens on port `8081` and binds to `0.0.0.0`. Open `http://localhost:8081/` on the host machine, or use the host's LAN address from another device.

The Options dialog is available from Rules during a game. Round sizes already dealt or in progress are locked; other changes apply to future deals. Player-cap changes take effect after the current game. The options control round sizes, card colors, cards per color, trump, and wild count (default 2).

The player limit is recalculated from those settings as:

```text
floor((number of colors * cards per color - (trump enabled ? 1 : 0)) / largest round size)
```

The reserved card is used as trump when trump is enabled. During a deal, bids remain private until every active player has selected a bid; a player can revise their selection until then. Round points appear after each trick, and each completed trick remains visible briefly before the next play.

Spectators can request to join; a strict majority of connected players must approve. Unapproved requests expire at the next round boundary, while approved requests wait for an available player slot. New players start with the rounded average of current players' settled scores and no round points or tricks.

Reconnect tokens are stored in the browser and preserve a player's in-memory session across temporary disconnects. Game state is not persisted across a server restart.

## Test

```sh
npm test
npm run coverage
```
