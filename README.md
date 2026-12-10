# RAGE3

RAGE3 runs standalone or as a game hosted by allGameLobby.

## Run

```sh
npm install
npm start
```

The server listens on port `8081` and binds to `0.0.0.0`. Open `http://localhost:8081/` on the host machine, or use the host's LAN address from another device.

To host Rage in allGameLobby, keep this folder under `games/Rage` and start the lobby server. The lobby discovers `serverconfig.js` and starts `rageLobbyServer.js` as a child process; it serves the game client and routes Socket.IO game actions through its shared connection. The standalone `npm start` server remains available for local play and testing.

The Options dialog is available from Rules during a game. Round sizes already dealt or in progress are locked; other changes apply to future deals. Player-cap changes take effect after the current game. The options control round sizes, card colors, cards per color, trump, and wild count (default 2).

The player limit is recalculated from those settings as:

```text
floor((number of colors * cards per color - (trump enabled ? 1 : 0)) / largest round size)
```

The reserved card is used as trump when trump is enabled. During a deal, bids remain private until every active player has selected a bid; a player can revise their selection until then. While bidding, green player names have bid and red names are still waiting. Round points appear after each trick, and each completed trick remains visible briefly before the next play.

In the lobby, a player can become a spectator at any time. Another player can move an unready player to spectator once two players are ready, or move a ready player to spectator while at least two ready players remain. A disconnected player who was ready requires removal votes from two other connected players; other disconnected lobby players can be removed immediately. During a game, removing a disconnected player who blocks the current phase requires a strict majority of the other connected players, with at least two votes.

Spectators can change their name while a game is active. Rejoining in the lobby is immediate when a player slot is available; during an active game, a strict majority of active players must approve before they join at the next round. New players start with the rounded average of current players' settled scores and no round points or tricks.

Reconnect tokens are stored in the browser and preserve a player's in-memory session across temporary disconnects. Game state is not persisted across a server restart.

## Test

```sh
npm test
npm run coverage
```
