"use strict";

var crypto = require("crypto");
var path = require("path");
var express = require("express");
var http = require("http");
var SocketServer = require("socket.io").Server;
var GameEngine = require("./server/rageGameEngine");

var RECONNECT_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
var CHAT_MESSAGE_LIMIT = 1000;
var END_GAME_KEYWORD = "!endgame";

function createServer(options) {
    options = options || {};
    var app = express();
    var staticDirectory = options.staticDirectory || path.join(__dirname, "htmlRage");
    if (options.serveStatic !== false) {
        app.use(express.static(staticDirectory));
    }

    var server = http.createServer(app);
    var io = options.io || new SocketServer(server, options.socketOptions || {});
    var engine = options.engine || GameEngine.createGameEngine({
        options: options.gameOptions,
        gracePeriodMs: options.gracePeriodMs,
        random: options.random,
        now: options.now,
        trickRevealMs: options.trickRevealMs
    });
    var activeSockets = new Map();
    var nextActivityId = 0;
    var trickRevealTimer = null;
    var trickRevealMs = options.trickRevealMs === undefined ?
        1500 : options.trickRevealMs;

    function createActivity(type, title, message, scope) {
        nextActivityId += 1;
        return {
            id: "activity-" + nextActivityId,
            type: type,
            title: title,
            message: String(message),
            scope: scope,
            timestamp: Date.now()
        };
    }

    function emitActivity(socket, type, title, message) {
        var activity = createActivity(type, title, message, "you");
        socket.emit("activity", activity);
        return activity;
    }

    function broadcastActivity(type, title, message) {
        var activity = createActivity(type, title, message, "everyone");
        activeSockets.forEach(function(socket) {
            if (socket.connected) {
                socket.emit("activity", activity);
            }
        });
        return activity;
    }

    function emitError(socket, error, callback) {
        var activity = emitActivity(socket, "error", "Action error", error.message);
        var result = { ok: false, error: error.message, id: activity.id };
        socket.emit("serverError", result);
        if (typeof callback === "function") {
            callback(result);
        }
    }

    function formatScores(results, scoreField) {
        return results.map(function(result) {
            var score = result[scoreField];
            var formattedScore = score > 0 ? "+" + score : String(score);
            return result.userName + " " + formattedScore;
        }).join(", ");
    }

    function publishEngineEvents() {
        if (typeof engine.drainEvents !== "function") {
            return;
        }
        engine.drainEvents().forEach(function(event) {
            var data = event.data || {};
            if (event.type === "playerReady") {
                broadcastActivity(
                    "game",
                    "Readiness changed",
                    data.userName + (data.ready ? " is ready." : " is not ready.")
                );
            } else if (event.type === "gameStarted") {
                broadcastActivity("game", "Game started", "The game has started.");
            } else if (event.type === "roundStarted") {
                broadcastActivity(
                    "game",
                    "Round started",
                    "Round " + (data.roundIndex + 1) + " (" + data.round +
                        " cards). " + data.leader + " leads."
                );
            } else if (event.type === "biddingComplete") {
                broadcastActivity(
                    "game",
                    "Bidding complete",
                    data.totalBid + " bid on " + data.roundSize + " cards."
                );
            } else if (event.type === "trickComplete") {
                broadcastActivity(
                    "game",
                    "Trick complete",
                    data.winner ? data.winner + " wins the trick." : "No one wins the trick."
                );
            } else if (event.type === "roundComplete") {
                broadcastActivity(
                    "game",
                    "Round complete",
                    "Round " + data.roundIndex + " scores: " +
                        formatScores(data.results, "roundScore") + "."
                );
            } else if (event.type === "gameEnded") {
                broadcastActivity(
                    "game",
                    "Game ended",
                    "Final scores: " + formatScores(data.results, "score") + "."
                );
            } else if (event.type === "optionsChanged") {
                broadcastActivity(
                    "game",
                    "Options updated",
                    "Rounds: " + data.cardsForRounds.join(", ") + "; " +
                        data.colorCount + " colors; largest card " +
                        (data.numPerSuit - 1) + "; wild cards " + data.wildCount +
                        "; trump " + (data.useTrump ? "on" : "off") +
                        "; player cap " + data.maxPlayers +
                        (data.nextMaxPlayers !== data.maxPlayers ?
                            " now, " + data.nextMaxPlayers + " after the game" : "") + "."
                );
            } else if (event.type === "joinRequested") {
                broadcastActivity(
                    "system",
                    "Join request",
                    data.userName + " asked to rejoin as a player."
                );
            } else if (event.type === "joinApprovalRecorded") {
                broadcastActivity(
                    "system",
                    "Join request approval",
                    data.userName + " has " + data.approvalCount + " of " +
                        data.requiredApprovals + " required approvals."
                );
            } else if (event.type === "joinApproved") {
                broadcastActivity(
                    "system",
                    "Join request approved",
                    data.userName + " can rejoin at the next available opportunity."
                );
            } else if (event.type === "joinRequestCanceled") {
                broadcastActivity(
                    "system",
                    "Join request canceled",
                    data.userName + " canceled their request to join."
                );
            } else if (event.type === "joinRequestExpired") {
                broadcastActivity(
                    "system",
                    "Join request expired",
                    data.userName + "'s request expired at the round boundary."
                );
            } else if (event.type === "participantDisconnected") {
                broadcastActivity("system", "Player disconnected", data.userName + " disconnected.");
            } else if (event.type === "participantReconnected") {
                broadcastActivity("system", "Player reconnected", data.userName + " reconnected.");
            } else if (event.type === "participantRemoved") {
                broadcastActivity("system", "Player removed", data.userName + " was removed.");
            } else if (event.type === "removalVoteRecorded") {
                broadcastActivity(
                    "system",
                    "Removal vote",
                    data.approvalCount + " of " + data.requiredApprovals +
                        " votes received to remove " + data.userName + "."
                );
            } else if (event.type === "participantDemoted") {
                broadcastActivity(
                    "system",
                    "Player became a spectator",
                    data.userName + " is now a spectator."
                );
            } else if (event.type === "participantPromoted") {
                broadcastActivity("system", "Player promoted", data.userName + " is now a player.");
            }
        });
    }

    function scheduleTrickReveal() {
        if (!engine.state.trickReveal || typeof engine.completeTrickReveal !== "function") {
            return;
        }
        var revealId = engine.state.trickRevealId;
        if (trickRevealTimer) {
            clearTimeout(trickRevealTimer);
        }
        trickRevealTimer = setTimeout(function() {
            trickRevealTimer = null;
            if (engine.completeTrickReveal(revealId)) {
                publishEngineEvents();
                emitState();
            }
        }, trickRevealMs);
    }

    function emitState() {
        activeSockets.forEach(function(socket, playerId) {
            if (socket.connected) {
                if (engine.state.phase === "lobby") {
                    socket.data.endGamePrompted = false;
                }
                socket.emit("gameState", engine.getClientState(playerId));
                socket.emit("userList", engine.getUserList(playerId));
            }
        });
    }

    function emitMessage(socket, text, color, isOwnMessage) {
        socket.emit("message", JSON.stringify({
            data: String(text),
            color: color || "#ffff00",
            isOwnMessage: Boolean(isOwnMessage)
        }));
    }

    function currentPlayer(socket) {
        if (!socket.data.playerId) {
            throw new Error("join the game before sending game actions");
        }
        var player = engine.getPlayerById(socket.data.playerId);
        if (!player || player.status === GameEngine.playerStatus.REMOVED) {
            throw new Error("participant is no longer in the game");
        }
        return player;
    }

    function action(socket, callback, operation) {
        try {
            currentPlayer(socket);
            var result = operation();
            publishEngineEvents();
            emitState();
            if (typeof callback === "function") {
                callback({ ok: true, result: result });
            }
        } catch (error) {
            emitError(socket, error, callback);
        }
    }

    function startGameIfReady() {
        var activePlayers = engine.getActivePlayers();
        if (activePlayers.length >= 2 && activePlayers.every(function(player) {
            return player.ready;
        })) {
            engine.startGame();
        }
    }

    function handleJoin(socket, payload, callback) {
        try {
            payload = payload && typeof payload === "object" ? payload : {};
            var token = typeof payload.token === "string" &&
                RECONNECT_TOKEN_PATTERN.test(payload.token) ? payload.token.toLowerCase() : null;
            var player = token && engine.getPlayerById(token);
            var isNewParticipant = !player || player.status === GameEngine.playerStatus.REMOVED;
            var previousName = player && player.userName;

            if (player && player.status === GameEngine.playerStatus.REMOVED) {
                player = null;
                token = null;
            }
            if (!token || !player) {
                token = crypto.randomBytes(32).toString("hex");
                player = engine.addPlayer(token, "Player");
            } else if (player.status === GameEngine.playerStatus.DISCONNECTED) {
                player = engine.reconnectPlayer(token);
            }

            if (payload.userName !== undefined && payload.userName !== "") {
                player = engine.setPlayerName(token, payload.userName);
            }
            if (!isNewParticipant && previousName !== player.userName) {
                broadcastActivity(
                    "system",
                    "Name changed",
                    previousName + " is now " + player.userName + "."
                );
            }

            var previousSocket = activeSockets.get(token);
            activeSockets.set(token, socket);
            socket.data.playerId = token;
            socket.data.joined = true;
            if (previousSocket && previousSocket !== socket && previousSocket.connected) {
                previousSocket.disconnect(true);
            }

            var joined = {
                token: token,
                playerId: player.publicId,
                userName: player.userName,
                role: player.role
            };
            socket.emit("joined", joined);
            if (isNewParticipant) {
                broadcastActivity(
                    "system",
                    "Player joined",
                    player.userName + " joined as " + player.role + "."
                );
            }
            emitActivity(socket, "system", "Connected", "Connected as " + player.userName + ".");
            publishEngineEvents();
            emitState();
            if (typeof callback === "function") {
                callback({ ok: true, player: joined });
            }
        } catch (error) {
            emitError(socket, error, callback);
        }
    }

    function handleChat(socket, data) {
        var parsed = data;
        if (typeof parsed === "string") {
            try {
                parsed = JSON.parse(parsed);
            } catch (error) {
                throw new Error("message must be valid JSON or an object");
            }
        }
        if (!parsed || typeof parsed.message !== "string" ||
            parsed.message.length > CHAT_MESSAGE_LIMIT) {
            throw new Error("message must be a string of at most 1000 characters");
        }
        var player = currentPlayer(socket);
        if (player.role === GameEngine.playerRole.PLAYER &&
            engine.state.phase !== "lobby" &&
            parsed.message.trim().toLowerCase() === END_GAME_KEYWORD) {
            socket.data.endGamePrompted = true;
            emitActivity(
                socket,
                "system",
                "End game enabled",
                "Confirm the End game button to return everyone to the lobby."
            );
            socket.emit("endGamePrompt");
            return;
        }
        emitMessage(socket, "You: " + parsed.message, "#ffffff", true);
        activeSockets.forEach(function(recipient, playerId) {
            if (recipient !== socket && recipient.connected) {
                var sender = engine.getPlayerById(player.playerId);
                emitMessage(
                    recipient,
                    sender.userName + ": " + parsed.message,
                    "#ffffff",
                    false
                );
            }
        });
    }

    io.on("connection", function(socket) {
        socket.data.playerId = null;
        socket.on("join", function(payload, callback) {
            handleJoin(socket, payload, callback);
        });

        socket.on("userName", function(userName, callback) {
            action(socket, callback, function() {
                var previousName = currentPlayer(socket).userName;
                var player = engine.setPlayerName(socket.data.playerId, userName);
                if (previousName !== player.userName) {
                    broadcastActivity(
                        "system",
                        "Name changed",
                        previousName + " is now " + player.userName + "."
                    );
                }
                return player.userName;
            });
        });

        socket.on("ready", function(ready, callback) {
            action(socket, callback, function() {
                engine.setReady(socket.data.playerId,
                    ready && typeof ready === "object" ? ready.ready : ready);
                startGameIfReady();
                return engine.state.phase;
            });
        });

        socket.on("makeSpectator", function(targetId, callback) {
            action(socket, callback, function() {
                var target = targetId ?
                    engine.getPlayerByPublicId(targetId) :
                    engine.getPlayerById(socket.data.playerId);
                if (!target) {
                    throw new Error("target participant was not found");
                }
                engine.makeSpectator(socket.data.playerId, target.playerId);
                startGameIfReady();
                return target.publicId;
            });
        });

        socket.on("endGame", function(_, callback) {
            action(socket, callback, function() {
                var player = currentPlayer(socket);
                if (player.role !== GameEngine.playerRole.PLAYER) {
                    throw new Error("only players can end the game");
                }
                if (!socket.data.endGamePrompted) {
                    throw new Error("send !endgame as the entire chat message first");
                }
                engine.endGame();
                return engine.state.phase;
            });
        });

        socket.on("bid", function(bid, callback) {
            action(socket, callback, function() {
                engine.recordBid(socket.data.playerId,
                    bid && typeof bid === "object" ? bid.bid : bid);
                return engine.state.phase;
            });
        });
        socket.on("recieveBid", function(bid, callback) {
            action(socket, callback, function() {
                engine.recordBid(socket.data.playerId,
                    bid && typeof bid === "object" ? bid.bid : bid);
                return engine.state.phase;
            });
        });

        socket.on("playCard", function(cardId, callback) {
            action(socket, callback, function() {
                engine.playCard(socket.data.playerId, cardId);
                scheduleTrickReveal();
                return engine.state.currentTurn;
            });
        });
        socket.on("cardSelected", function(card, callback) {
            action(socket, callback, function() {
                engine.playCard(socket.data.playerId, card);
                scheduleTrickReveal();
                return engine.state.currentTurn;
            });
        });
        socket.on("setWild", function(data, callback) {
            action(socket, callback, function() {
                if (!data || typeof data !== "object") {
                    throw new Error("wild card selection must include a card, color, and rank");
                }
                return engine.setWild(
                    socket.data.playerId,
                    data.cardId,
                    data.color,
                    data.number
                );
            });
        });

        socket.on("options", function(changes, callback) {
            action(socket, callback, function() {
                var rules = engine.updateOptions(changes);
                socket.emit("optionsUpdated", rules);
                return rules;
            });
        });

        socket.on("getRules", function(callback) {
            try {
                currentPlayer(socket);
                var rules = engine.getRules();
                socket.emit("rules", rules);
                if (typeof callback === "function") {
                    callback({ ok: true, rules: rules });
                }
            } catch (error) {
                emitError(socket, error, callback);
            }
        });

        socket.on("removePlayer", function(targetId, callback) {
            action(socket, callback, function() {
                var target = engine.getPlayerByPublicId(targetId);
                if (!target) {
                    throw new Error("target participant was not found");
                }
                engine.removePlayer(socket.data.playerId, target.playerId, "removed by another player");
                scheduleTrickReveal();
                activeSockets.delete(target.playerId);
                return target.publicId;
            });
        });

        socket.on("requestJoin", function(_, callback) {
            action(socket, callback, function() {
                return engine.requestJoin(socket.data.playerId);
            });
        });
        socket.on("acceptJoin", function(targetId, callback) {
            action(socket, callback, function() {
                var target = engine.getPlayerByPublicId(targetId);
                if (!target) {
                    throw new Error("spectator was not found");
                }
                return engine.acceptJoinRequest(socket.data.playerId, target.playerId);
            });
        });
        socket.on("cancelJoinRequest", function(_, callback) {
            action(socket, callback, function() {
                return engine.cancelJoinRequest(socket.data.playerId);
            });
        });

        socket.on("message", function(data, callback) {
            try {
                handleChat(socket, data);
                if (typeof callback === "function") {
                    callback({ ok: true });
                }
            } catch (error) {
                emitError(socket, error, callback);
            }
        });

        socket.on("disconnect", function() {
            var playerId = socket.data.playerId;
            if (playerId && activeSockets.get(playerId) === socket) {
                activeSockets.delete(playerId);
                engine.disconnectPlayer(playerId);
                publishEngineEvents();
                emitState();
            }
        });
    });

    return {
        app: app,
        io: io,
        engine: engine,
        server: server,
        activeSockets: activeSockets,
        listen: function(port, host, callback) {
            if (typeof host === "function") {
                callback = host;
                host = undefined;
            }
            return server.listen(
                port === undefined ? (options.port || 8081) : port,
                host || options.host || "0.0.0.0",
                callback
            );
        },
        close: function(callback) {
            if (trickRevealTimer) {
                clearTimeout(trickRevealTimer);
                trickRevealTimer = null;
            }
            if (typeof io.close === "function") {
                return io.close(callback);
            }
            if (!server.listening) {
                if (callback) {
                    callback();
                }
                return;
            }
            return server.close(callback);
        }
    };
}

module.exports = createServer;
module.exports.createServer = createServer;

if (require.main === module) {
    createServer().listen(8081, "0.0.0.0", function() {
        console.log("RAGE server listening on port 8081");
    });
}
