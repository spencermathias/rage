var expect = require("chai").expect;
var http = require("http");
var ioClient = require("socket.io-client");
var createServer = require("../RageServer").createServer;

function listen(server) {
    return new Promise(function(resolve) {
        server.listen(0, function() {
            resolve(server.server.address().port);
        });
    });
}

function connectClient(port) {
    return new Promise(function(resolve, reject) {
        var client = ioClient("http://127.0.0.1:" + port, {
            forceNew: true,
            reconnection: false
        });
        var timer = setTimeout(function() {
            client.close();
            reject(new Error("timed out connecting to game server"));
        }, 2000);
        client.once("connect", function() {
            clearTimeout(timer);
            resolve(client);
        });
        client.once("connect_error", function(error) {
            clearTimeout(timer);
            reject(error);
        });
    });
}

function emitAck(socket, event, payload) {
    return new Promise(function(resolve, reject) {
        var timer = setTimeout(function() {
            reject(new Error("timed out waiting for " + event + " acknowledgement"));
        }, 2000);
        socket.emit(event, payload, function(result) {
            clearTimeout(timer);
            resolve(result);
        });
    });
}

function nextEvent(socket, event, predicate) {
    return new Promise(function(resolve, reject) {
        var timer = setTimeout(function() {
            socket.removeListener(event, onEvent);
            reject(new Error("timed out waiting for " + event));
        }, 2000);
        function onEvent(value) {
            if (!predicate || predicate(value)) {
                clearTimeout(timer);
                socket.removeListener(event, onEvent);
                resolve(value);
            }
        }
        socket.on(event, onEvent);
    });
}

function closeServer(server) {
    if (!server) {
        return Promise.resolve();
    }
    return new Promise(function(resolve) {
        server.close(resolve);
    });
}

function waitFor(condition) {
    return new Promise(function(resolve, reject) {
        var interval = setInterval(function() {
            if (condition()) {
                clearInterval(interval);
                clearTimeout(timeout);
                resolve();
            }
        }, 10);
        var timeout = setTimeout(function() {
            clearInterval(interval);
            reject(new Error("timed out waiting for server state"));
        }, 2000);
    });
}

describe("standalone RAGE Socket.IO server", function() {
    var server;
    var clients;

    beforeEach(function() {
        clients = [];
    });

    afterEach(function() {
        clients.forEach(function(client) { client.close(); });
        return closeServer(server).then(function() {
            server = null;
        });
    });

    it("serves the client and joins players with private reconnect credentials", async function() {
        server = createServer();
        var port = await listen(server);
        var response = await new Promise(function(resolve, reject) {
            http.get("http://127.0.0.1:" + port + "/", function(result) {
                var chunks = [];
                result.on("data", function(chunk) { chunks.push(chunk); });
                result.on("end", function() {
                    resolve({ status: result.statusCode, body: Buffer.concat(chunks).toString() });
                });
            }).on("error", reject);
        });
        expect(response.status).to.equal(200);
        expect(response.body).to.contain("rageClient.js");
        expect(response.body).to.contain("!endgame");

        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoined = nextEvent(first, "joined");
        var secondJoined = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        var joined = await Promise.all([firstJoined, secondJoined]);

        expect(joined[0].token).to.match(/^[a-f0-9]{64}$/);
        expect(joined[0].playerId).not.to.equal(joined[0].token);
        expect(server.engine.getPlayerById(joined[0].token).userName).to.equal("Alice");
        var publicState = JSON.stringify(server.engine.getClientState(joined[0].token));
        expect(publicState).not.to.contain(joined[0].token);
        expect(JSON.stringify(server.engine.getUserList(joined[0].token)))
            .not.to.contain(joined[0].token);
    });

    it("starts through readiness, accepts bids, and broadcasts chat", async function() {
        server = createServer({
            gameOptions: {
                cardsForRounds: [1],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 2
                }
            }
        });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoined = nextEvent(first, "joined");
        var secondJoined = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        var joined = await Promise.all([firstJoined, secondJoined]);

        expect((await emitAck(first, "ready", true)).ok).to.equal(true);
        expect(server.engine.state.phase).to.equal("lobby");
        expect((await emitAck(second, "ready", true)).ok).to.equal(true);
        expect(server.engine.state.phase).to.equal("bidding");
        expect((await emitAck(first, "bid", 0)).ok).to.equal(true);
        expect((await emitAck(second, "bid", 1)).ok).to.equal(true);
        expect(server.engine.state.phase).to.equal("playing");

        var receivedChat = nextEvent(second, "message", function(value) {
            return JSON.parse(value).data === "Alice: hello";
        });
        var senderEcho = nextEvent(first, "message", function(value) {
            return JSON.parse(value).data === "You: hello";
        });
        expect((await emitAck(first, "message", JSON.stringify({ message: "hello" }))).ok)
            .to.equal(true);
        var messages = await Promise.all([receivedChat, senderEcho]);
        expect(JSON.parse(messages[0]).isOwnMessage).to.equal(false);
        expect(JSON.parse(messages[1]).isOwnMessage).to.equal(true);
        expect(joined[0].playerId).not.to.equal(joined[1].playerId);
    });

    it("holds the completed trick on the server and rejects plays until its reveal ends", async function() {
        server = createServer({
            random: function() { return 0; },
            trickRevealMs: 300,
            gameOptions: {
                cardsForRounds: [2],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 3
                }
            }
        });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoined = nextEvent(first, "joined");
        var secondJoined = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        var joined = await Promise.all([firstJoined, secondJoined]);
        await emitAck(first, "ready", true);
        await emitAck(second, "ready", true);

        var leader = server.engine.getPlayerById(server.engine.state.currentTurn);
        var follower = server.engine.getPlayers().filter(function(player) {
            return player !== leader;
        })[0];
        leader.hand = [
            { id: "leader-first", type: "number", color: "#ff0000", number: 2 },
            { id: "leader-next", type: "number", color: "#ff0000", number: 1 }
        ];
        follower.hand = [
            { id: "follower-first", type: "number", color: "#ff0000", number: 1 },
            { id: "follower-next", type: "number", color: "#ff0000", number: 0 }
        ];
        var leaderSocket = leader.playerId === joined[0].token ? first : second;
        var followerSocket = leaderSocket === first ? second : first;
        await emitAck(leaderSocket, "bid", 0);
        await emitAck(followerSocket, "bid", 0);
        expect((await emitAck(leaderSocket, "playCard", "leader-first")).ok).to.equal(true);
        expect((await emitAck(followerSocket, "playCard", "follower-first")).ok).to.equal(true);
        expect(server.engine.state.trickReveal).to.equal(true);
        expect(server.engine.getClientState(leader.playerId).lastTrick).to.have.length(2);
        var rejected = await emitAck(leaderSocket, "playCard", "leader-next");
        expect(rejected.ok).to.equal(false);
        expect(rejected.error).to.contain("still being revealed");

        await waitFor(function() { return !server.engine.state.trickReveal; });
        expect(server.engine.state.currentTurn).to.equal(leader.playerId);
        expect((await emitAck(leaderSocket, "playCard", "leader-next")).ok).to.equal(true);
    });

    it("broadcasts game activity and reports each rejected action only to its player", async function() {
        server = createServer({
            random: function() { return 0; },
            gameOptions: {
                cardsForRounds: [1],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 2
                }
            }
        });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoined = nextEvent(first, "joined");
        var secondJoined = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        await Promise.all([firstJoined, secondJoined]);

        var firstEvents = [];
        var secondEvents = [];
        first.on("activity", function(event) { firstEvents.push(event); });
        second.on("activity", function(event) { secondEvents.push(event); });
        var aliceReady = nextEvent(first, "activity", function(event) {
            return event.title === "Readiness changed" &&
                event.message === "Alice is ready.";
        });
        await emitAck(first, "ready", true);
        expect((await aliceReady).scope).to.equal("everyone");

        var started = nextEvent(first, "activity", function(event) {
            return event.title === "Game started";
        });
        var roundStarted = nextEvent(first, "activity", function(event) {
            return event.title === "Round started";
        });
        await emitAck(second, "ready", true);
        await Promise.all([started, roundStarted]);

        var bidsComplete = nextEvent(first, "activity", function(event) {
            return event.title === "Bidding complete";
        });
        await emitAck(first, "bid", 0);
        await emitAck(second, "bid", 1);
        expect((await bidsComplete).message).to.equal("1 bid on 1 cards.");

        firstEvents.length = 0;
        secondEvents.length = 0;
        var privateError = nextEvent(first, "activity", function(event) {
            return event.type === "error";
        });
        var rejected = await emitAck(first, "bid", 0);
        var errorActivity = await privateError;
        await new Promise(function(resolve) { setTimeout(resolve, 20); });

        expect(rejected.ok).to.equal(false);
        expect(rejected.id).to.equal(errorActivity.id);
        expect(errorActivity.scope).to.equal("you");
        expect(firstEvents.filter(function(event) {
            return event.id === errorActivity.id;
        })).to.have.length(1);
        expect(secondEvents.filter(function(event) {
            return event.id === errorActivity.id;
        })).to.have.length(0);
    });

    it("ends an active game through Socket.IO and returns players to the lobby", async function() {
        server = createServer({
            gameOptions: {
                cardsForRounds: [1, 1],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 2
                }
            }
        });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoined = nextEvent(first, "joined");
        var secondJoined = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        await Promise.all([firstJoined, secondJoined]);

        await emitAck(first, "ready", true);
        await emitAck(second, "ready", true);
        expect(server.engine.state.phase).to.equal("bidding");

        expect((await emitAck(first, "endGame", null)).ok).to.equal(false);
        var regularChat = nextEvent(second, "message", function(value) {
            return JSON.parse(value).data === "Alice: not !endgame yet";
        });
        await emitAck(first, "message", JSON.stringify({ message: "not !endgame yet" }));
        await regularChat;

        var endGamePrompt = nextEvent(first, "endGamePrompt");
        var promptSentToSecondPlayer = false;
        second.once("endGamePrompt", function() {
            promptSentToSecondPlayer = true;
        });
        await emitAck(first, "message", JSON.stringify({ message: "  !EnDgAmE  " }));
        await endGamePrompt;
        await new Promise(function(resolve) { setTimeout(resolve, 20); });
        expect(promptSentToSecondPlayer).to.equal(false);

        var resetState = nextEvent(second, "gameState", function(snapshot) {
            return snapshot.phase === "lobby" && snapshot.round === 0;
        });
        var endGameActivity = nextEvent(second, "activity", function(event) {
            return event.title === "Game ended";
        });
        var ended = await emitAck(first, "endGame", null);
        var lobby = await resetState;
        expect((await endGameActivity).message).to.contain("Final scores:");

        expect(ended.ok).to.equal(true);
        expect(ended.result).to.equal("lobby");
        expect(server.engine.state.phase).to.equal("lobby");
        expect(server.engine.state.lastResults).to.have.length(2);
        expect(lobby.players.every(function(player) { return !player.ready; })).to.equal(true);
        expect(lobby.self.hand).to.deep.equal([]);
    });

    it("validates names and options and accepts the legacy bid and card event names", async function() {
        server = createServer({
            random: function() { return 0; },
            gameOptions: {
                cardsForRounds: [1],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 2
                }
            }
        });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoin = nextEvent(first, "joined");
        var secondJoin = nextEvent(second, "joined");
        first.emit("join", { userName: "Alice" });
        second.emit("join", { userName: "Bob" });
        var identities = await Promise.all([firstJoin, secondJoin]);

        var rules = await new Promise(function(resolve) {
            first.emit("getRules", function(result) { resolve(result); });
        });
        expect(rules.ok).to.equal(true);
        expect(rules.rules.maxPlayers).to.equal(3);
        expect((await emitAck(first, "userName", "   ")).ok).to.equal(false);
        expect((await emitAck(first, "options", { unsupported: true })).ok).to.equal(false);
        var optionsActivity = nextEvent(first, "activity", function(event) {
            return event.title === "Options updated";
        });
        var updated = await emitAck(first, "options", {
            cardsForRounds: [1],
            cardOptions: {
                colors: ["#ff0000", "#0000ff", "#00ff00"],
                numPerSuit: 2
            }
        });
        expect((await optionsActivity).message).to.contain("player cap 5");
        expect(updated.ok).to.equal(true);
        expect(updated.result.maxPlayers).to.equal(5);

        await emitAck(first, "ready", { ready: true });
        await emitAck(second, "ready", { ready: true });
        expect((await emitAck(first, "recieveBid", { bid: 0 })).ok).to.equal(true);
        expect((await emitAck(second, "bid", { bid: 1 })).ok).to.equal(true);
        var notTurn = await emitAck(second, "playCard", "not-a-card");
        expect(notTurn.ok).to.equal(false);
        var firstPlayer = server.engine.getPlayerById(server.engine.state.currentTurn);
        var turnSocket = firstPlayer.playerId === identities[0].token ? first : second;
        var played = await emitAck(turnSocket, "cardSelected", {
            id: firstPlayer.hand[0].id
        });
        expect(played.ok).to.equal(true);
        var otherPlayer = server.engine.getPlayerById(server.engine.state.currentTurn);
        var otherSocket = otherPlayer.playerId === identities[0].token ? first : second;
        var roundComplete = nextEvent(first, "activity", function(event) {
            return event.title === "Round complete";
        });
        var gameEnded = nextEvent(first, "activity", function(event) {
            return event.title === "Game ended";
        });
        expect((await emitAck(otherSocket, "playCard", otherPlayer.hand[0].id)).ok).to.equal(true);
        expect((await roundComplete).message).to.contain("Round 1 scores:");
        expect((await gameEnded).message).to.contain("Final scores:");
    });

    it("reconnects by stable token and ignores the replaced socket's stale disconnect", async function() {
        server = createServer();
        var port = await listen(server);
        var original = await connectClient(port);
        clients.push(original);
        var firstJoin = nextEvent(original, "joined");
        original.emit("join", { userName: "Returning" });
        var identity = await firstJoin;
        var replacement = await connectClient(port);
        clients.push(replacement);
        var reconnect = nextEvent(replacement, "joined");
        replacement.emit("join", { token: identity.token });
        var restored = await reconnect;

        expect(restored.token).to.equal(identity.token);
        expect(restored.playerId).to.equal(identity.playerId);
        expect(server.engine.getPlayerById(identity.token).status).to.equal("connected");
    });

    it("restores a disconnected participant from their reconnect token", async function() {
        server = createServer();
        var port = await listen(server);
        var original = await connectClient(port);
        clients.push(original);
        var firstJoin = nextEvent(original, "joined");
        original.emit("join", { userName: "Disconnected" });
        var identity = await firstJoin;
        original.disconnect();

        await new Promise(function(resolve, reject) {
            var timeout = setTimeout(function() {
                clearInterval(interval);
                reject(new Error("server did not record the disconnect"));
            }, 2000);
            var interval = setInterval(function() {
                if (server.engine.getPlayerById(identity.token).status === "disconnected") {
                    clearTimeout(timeout);
                    clearInterval(interval);
                    resolve();
                }
            }, 10);
        });

        var restoredSocket = await connectClient(port);
        clients.push(restoredSocket);
        var restoredEvent = nextEvent(restoredSocket, "joined");
        var reconnectActivity = nextEvent(restoredSocket, "activity", function(event) {
            return event.title === "Player reconnected";
        });
        restoredSocket.emit("join", { token: identity.token });
        var restored = await restoredEvent;
        expect((await reconnectActivity).scope).to.equal("everyone");
        expect(restored.token).to.equal(identity.token);
        expect(restored.playerId).to.equal(identity.playerId);
        expect(server.engine.getPlayerById(identity.token).status).to.equal("connected");
    });

    it("allows immediately removing a disconnected unready player from the lobby", async function() {
        server = createServer({ gracePeriodMs: 0 });
        var port = await listen(server);
        var first = await connectClient(port);
        var second = await connectClient(port);
        clients.push(first, second);
        var firstJoin = nextEvent(first, "joined");
        var secondJoin = nextEvent(second, "joined");
        first.emit("join", { userName: "Connected" });
        second.emit("join", { userName: "Disconnected" });
        var identities = await Promise.all([firstJoin, secondJoin]);
        second.disconnect();
        await waitFor(function() {
            return server.engine.getPlayerById(identities[1].token).status === "disconnected";
        });

        var removed = await emitAck(first, "removePlayer", identities[1].playerId);
        expect(removed.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[1].token).status).to.equal("removed");
        expect(server.engine.state.phase).to.equal("lobby");
    });

    it("requires two removal votes for a disconnected lobby player who was ready", async function() {
        server = createServer({ gracePeriodMs: 60000 });
        var port = await listen(server);
        var sockets = await Promise.all([
            connectClient(port),
            connectClient(port),
            connectClient(port),
            connectClient(port)
        ]);
        clients.push.apply(clients, sockets);
        var joins = sockets.map(function(socket, index) {
            var joined = nextEvent(socket, "joined");
            socket.emit("join", { userName: "Player " + index });
            return joined;
        });
        var identities = await Promise.all(joins);
        await emitAck(sockets[0], "ready", true);
        sockets[0].disconnect();
        await waitFor(function() {
            return server.engine.getPlayerById(identities[0].token).status === "disconnected";
        });

        var firstVote = await emitAck(sockets[1], "removePlayer", identities[0].playerId);
        expect(firstVote.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[0].token).status).to.equal("disconnected");
        var secondVote = await emitAck(sockets[2], "removePlayer", identities[0].playerId);
        expect(secondVote.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[0].token).status).to.equal("removed");
        expect(server.engine.state.phase).to.equal("lobby");
    });

    it("allows lobby players to become spectators and spectators to change names", async function() {
        server = createServer();
        var port = await listen(server);
        var sockets = await Promise.all([
            connectClient(port),
            connectClient(port),
            connectClient(port),
            connectClient(port)
        ]);
        clients.push.apply(clients, sockets);
        var joins = sockets.map(function(socket, index) {
            var joined = nextEvent(socket, "joined");
            socket.emit("join", { userName: "Player " + index });
            return joined;
        });
        var identities = await Promise.all(joins);
        await emitAck(sockets[0], "ready", true);
        await emitAck(sockets[1], "ready", true);
        await emitAck(sockets[2], "ready", true);

        var demoted = await emitAck(sockets[0], "makeSpectator", identities[3].playerId);
        expect(demoted.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[3].token).role).to.equal("spectator");
        expect(server.engine.state.phase).to.equal("bidding");
        server.engine.setPhase("playing");
        var renamed = await emitAck(sockets[3], "userName", "Changed spectator");
        expect(renamed.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[3].token).userName)
            .to.equal("Changed spectator");
        var activeRequest = await emitAck(sockets[3], "requestJoin", null);
        expect(activeRequest.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[3].token).joinApproved).to.equal(false);
        await emitAck(sockets[0], "acceptJoin", identities[3].playerId);
        expect(server.engine.getPlayerById(identities[3].token).joinApproved).to.equal(false);
        await emitAck(sockets[1], "acceptJoin", identities[3].playerId);
        expect(server.engine.getPlayerById(identities[3].token).joinApproved).to.equal(true);
        server.engine.setPhase("lobby");
        await emitAck(sockets[3], "cancelJoinRequest", null);
        var rejoined = await emitAck(sockets[3], "requestJoin", null);
        expect(rejoined.ok).to.equal(true);
        expect(server.engine.getPlayerById(identities[3].token).role).to.equal("player");
    });

    it("requires two active player votes to remove a disconnected player blocking the turn", async function() {
        server = createServer({
            gracePeriodMs: 0,
            random: function() { return 0; },
            gameOptions: {
                cardsForRounds: [1],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 3
                }
            }
        });
        var port = await listen(server);
        var players = await Promise.all([
            connectClient(port),
            connectClient(port),
            connectClient(port),
            connectClient(port)
        ]);
        clients.push.apply(clients, players);
        var joins = players.map(function(socket, index) {
            var joined = nextEvent(socket, "joined");
            socket.emit("join", { userName: "Player " + index });
            return joined;
        });
        var identities = await Promise.all(joins);
        await Promise.all(players.map(function(socket) {
            return emitAck(socket, "ready", true);
        }));
        await Promise.all(players.map(function(socket) {
            return emitAck(socket, "bid", 0);
        }));
        var current = server.engine.state.currentTurn;
        expect(current).to.be.a("string");

        var targetIndex = identities.findIndex(function(identity) {
            return identity.token === current;
        });
        var targetSocket = clients[targetIndex];
        targetSocket.disconnect();
        await waitFor(function() {
            return server.engine.getPlayerById(current).status === "disconnected";
        });
        var voters = players.filter(function(socket, index) {
            return index !== targetIndex;
        });
        await emitAck(voters[0], "removePlayer", identities[targetIndex].playerId);
        expect(server.engine.getPlayerById(current).status).to.equal("disconnected");
        await emitAck(voters[1], "removePlayer", identities[targetIndex].playerId);
        expect(server.engine.getPlayerById(current).status).to.equal("removed");
    });

    it("rejects malformed or oversized chat messages without invoking game actions", async function() {
        server = createServer();
        var port = await listen(server);
        var client = await connectClient(port);
        clients.push(client);
        var joined = nextEvent(client, "joined");
        client.emit("join", { userName: "Safe" });
        var identity = await joined;

        var malformed = await emitAck(client, "message", "{bad json");
        var oversized = await emitAck(client, "message", {
            message: new Array(1002).join("x")
        });
        expect(malformed.ok).to.equal(false);
        expect(oversized.ok).to.equal(false);
        expect(server.engine.getPlayerById(identity.token).status).to.equal("connected");
    });

    it("requires a joined participant for rules and game actions", async function() {
        server = createServer();
        var port = await listen(server);
        var client = await connectClient(port);
        clients.push(client);

        var unauthorizedRules = await new Promise(function(resolve) {
            client.emit("getRules", function(result) { resolve(result); });
        });
        expect(unauthorizedRules.ok).to.equal(false);
        expect((await emitAck(client, "message", { message: "before join" })).ok).to.equal(false);

        var joined = nextEvent(client, "joined");
        client.emit("join", { userName: "Original" });
        var identity = await joined;
        expect((await emitAck(client, "userName", "Changed")).ok).to.equal(true);
        expect((await emitAck(client, "removePlayer", "unknown-public-id")).ok).to.equal(false);
        expect(server.engine.getPlayerById(identity.token).userName).to.equal("Changed");
    });
});
