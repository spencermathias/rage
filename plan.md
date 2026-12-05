## Plan: Live Disconnect Player Handling

Build live-session persistence and timeout/removal rules for the trick-taking game. `server/rageGameEngine.js` is the intended authoritative card/bid/play engine and is being implemented incrementally from its preliminary stubs. MySQL will hold the active player snapshot needed during client disconnects, while server restart recovery is explicitly excluded and the active session may be cleared on startup. The implementation will be tested with Mocha and Chai.

**Steps**
1. Establish the game-state contract in `server/rageGameEngine.js`: define `gameId`, phase (`lobby`,`bidding` or `playing`), round, player identity, hand, bid, tricks won, score, connection status, current turn, role, and timestamps. Keep Socket.IO `socket.id` as a connection handle only; use a stable random `playerId`/reconnect token for a player.
2. Add project test/dependency infrastructure: create `package.json` scripts and dependencies for `mysql2`, `mocha`, `chai`, and a test-friendly database/repository injection path. Keep production MySQL access behind a repository interface so unit tests do not require a live MySQL server.
3. Add MySQL schema/migrations for one active game session and its players. Store only live-session recovery data: stable player identity, reconnect token hash, name, seat/order, serialized hand, bid and bid status, tricks won, score, current phase/turn eligibility, connection status, disconnected timestamp, removal timestamp/reason, and optimistic version/update timestamps. Do not store chat text, Socket.IO IDs as identity, or durable completed-game history unless later requested.
4. Implement a `PlayerSessionRepository` with parameterized queries and atomic updates for: create/update player snapshot, mark disconnected, reconnect by token, mark removed from the current round, and list active players. Add transaction/version checks so two clients cannot remove or reconnect the same player inconsistently.
5. Implement connection lifecycle integration: on connect, issue or accept a stable reconnect token; on valid reconnect, attach the socket to the existing player record and restore only that player’s private hand plus the current public state. On disconnect, persist `disconnected` and `disconnectedAt` without deleting their cards or score.
6. Implement bidding policy in `server/rageGameEngine.js`: other players may continue bidding while a disconnected player has not bid. If the disconnected player is the only remaining bidder, expose a `remove player from round` action to any connected active player after a 500 ms grace period. Spectators cannot remove players. The server must verify that the target is disconnected, has not bid, and is blocking completion; reject client-side removal attempts that do not meet those conditions. Removing them marks the player inactive for the round, records a reason, excludes them from completion checks, and updates/broadcasts the user list and bidding state.
7. Implement playing policy: other players continue playing until the disconnected player becomes the current turn. At that point expose the same removal action to any connected active player after the 500 ms grace period. Verify server-side that the target is disconnected and currently owns the turn; then remove them from the round, resolve turn order to the next eligible player, and continue without losing the trick state. Do not automatically discard the player’s hand before the removal decision.
8. Define reconnect/removal race behavior: a reconnect accepted before removal restores the player and cancels the pending removal condition; a removal that commits first makes the player unable to resume that round. Use a single transaction/version check for both paths and broadcast the resulting state to all clients.
9. Add Mocha/Chai tests in layers: repository tests using a stubbed database adapter; game-service tests for bidding continuation, last-bidder removal eligibility, play-turn removal eligibility, non-eligible removal rejection, reconnect-before-removal, removal-before-reconnect, turn advancement, and preservation of hand/bid/score; socket integration tests using fake sockets to verify emitted state/messages and handler authorization. Add a MySQL integration test suite gated by `MYSQL_TEST_URL` for schema/transaction behavior.
11. Verify with `npm test`, `node --check` on changed server modules, and the gated MySQL integration tests. Manually exercise: disconnect during non-blocking bidding, disconnect as final bidder, disconnect during another player’s turn, disconnect as current player, reconnect before removal, and removal followed by continued play.

**Relevant files**
- `rageServer.js` — keep Socket.IO connection setup and inject repository/game services; remove the duplicate inline disconnect handler and avoid putting game rules in the entry point.
- `server/sideBarItems.js` — retain chat/sidebar socket registration and add only message/event wiring needed for removal/reconnect notifications.
- `server/sideBarItems.json` — configurable text for disconnect, reconnect, removal availability, removal result, and validation errors.
- `server/` — add the player-session repository, database connection/configuration, schema/migration, and authoritative disconnect/removal service modules.
- `test/` — add Mocha/Chai unit and socket-level tests, plus separately gated MySQL integration tests.
- `package.json` — add runtime/test dependencies and scripts.

**Verification**
1. Unit-test all state-transition rules without requiring MySQL.
2. Run repository tests against a fake adapter and verify all SQL calls are parameterized.
3. Run `npm test` and `node --check` for every changed JavaScript module.
4. When `MYSQL_TEST_URL` is configured, run migration and transaction tests against a disposable test schema.
5. Confirm restart behavior is intentionally documented: startup clears or creates a new active `gameId`; no reconnect after server restart is promised.

**Decisions**
- The server is authoritative for cards, bids, turns, scores, and removal eligibility.
- `socket.id` is never the durable player identity.
- MySQL stores active-session player snapshots, not chat or permanent history.
- During bidding, only a disconnected player who has not submitted a bid when all other connected active players have bid can be removed, and only after 500 ms.
- During play, only a disconnected player whose turn has arrived can be removed, and only after 500 ms.
- A successful removal is explicit, transactional, and lets the remaining group continue.
- Server restart recovery is excluded; active data may be deleted/reset at startup.
- `rageGameEngine.js` is the existing game-engine boundary; its preliminary transitions are the implementation starting point, not a missing-subsystem dependency.
- Any connected active player may remove a blocked disconnected player; spectators cannot remove players.
- A spectator may substitute for an absent player only after a strict majority of the other active players approves.

**Further Considerations**
1. Define majority as strictly more than half of the other connected active players; ties do not approve substitution.
2. The initial engine implementation is complete for lifecycle rules and repository primitives; next implementation work is Socket.IO integration and the full card/bid/play transitions.