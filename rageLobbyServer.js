"use strict";

var createServer = require("./RageServer").createServer;
var sockets = new Map();
var connectionHandler;

var io = {
    on: function(event, listener) {
        if (event === "connection") {
            connectionHandler = listener;
        }
        return this;
    }
};

createServer({ io: io, serveStatic: false });

function send(playerId, command, data) {
    if (typeof process.send === "function") {
        process.send({ playerID: playerId, command: command, data: data });
    }
}

function createSocket(playerId) {
    var handlers = Object.create(null);
    var socket = {
        id: playerId,
        data: {},
        connected: true,
        on: function(event, listener) {
            handlers[event] = listener;
            return this;
        },
        emit: function(event, data) {
            send(playerId, event, data);
            return this;
        }
    };

    socket.handle = function(event, data, callback) {
        var handler = handlers[event];
        if (typeof handler !== "function") {
            if (typeof callback === "function") {
                callback({ ok: false, error: "Unknown game action: " + event });
            }
            return;
        }
        handler(data, callback);
    };
    socket.disconnect = function() {
        socket.connected = false;
        if (typeof handlers.disconnect === "function") {
            handlers.disconnect();
        }
    };
    connectionHandler(socket);
    return socket;
}

process.on("message", function(message) {
    if (!message || message.gameID === undefined || !message.data) {
        return;
    }

    var playerId = String(message.gameID);
    var data = message.data;
    var socket = sockets.get(playerId);
    if (!socket) {
        socket = createSocket(playerId);
        sockets.set(playerId, socket);
    }
    socket.connected = true;

    if (data.command === "disconnect") {
        socket.disconnect();
        return;
    }

    if (data.command === "onReConnect") {
        return;
    }

    if (data.command === "__rageRequest") {
        var request = data.data;
        if (!request || typeof request.event !== "string") {
            send(playerId, "__rageAck", {
                requestId: request && request.requestId,
                result: { ok: false, error: "Invalid game action request." }
            });
            return;
        }
        socket.handle(request.event, request.payload, function(result) {
            send(playerId, "__rageAck", {
                requestId: request.requestId,
                result: result
            });
        });
        return;
    }

    if (typeof data.command === "string") {
        var acknowledge;
        if (message.acknowledgementID !== undefined) {
            acknowledge = function(result) {
                if (typeof process.send === "function") {
                    process.send({
                        playerID: playerId,
                        acknowledgementID: message.acknowledgementID,
                        acknowledgementResult: result
                    });
                }
            };
        }
        socket.handle(data.command, data.data, acknowledge);
    }
});

if (typeof process.send === "function") {
    process.send({ playerID: "first comunication" });
    process.send({ playerID: "use", path: "./htmlRage" });
}
