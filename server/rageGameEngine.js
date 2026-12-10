"use strict";

var crypto = require("crypto");

var gameMode = {
    LOBBY: "lobby",
    BIDDING: "bidding",
    PLAYING: "playing",
    END: "end"
};

var playerRole = {
    PLAYER: "player",
    SPECTATOR: "spectator",
    WAITING: "waiting"
};

var playerStatus = {
    CONNECTED: "connected",
    DISCONNECTED: "disconnected",
    REMOVED: "removed"
};

var DEFAULT_OPTIONS = {
    cardsForRounds: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
    useTrump: true,
    wildCount: 2,
    cardOptions: {
        colors: ["#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff8c00", "#a510a5"],
        numPerSuit: 16
    }
};

var SPECIAL_CARDS = {
    out: 4,
    change: 4,
    plus: 2,
    minus: 2
};

var MIN_PLAYERS = 2;
var DEFAULT_GRACE_PERIOD_MS = 500;
var PLUS_BONUS = 5;
var MINUS_PENALTY = -5;
var TRICK_SCORE = 1;
var EXACT_BID_BONUS = 10;
var MISSED_BID_PENALTY = -5;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isInteger(value) {
    return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
}

function isSafeInteger(value) {
    return typeof value === "number" && Number.isSafeInteger(value);
}

function validColor(value) {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function calculateMaxPlayers(options) {
    var maxRoundSize = Math.max(1, Math.max.apply(null, options.cardsForRounds));
    var numericCards = options.cardOptions.colors.length * options.cardOptions.numPerSuit;
    if (options.useTrump !== false) {
        numericCards -= 1;
    }
    return Math.floor(numericCards / maxRoundSize);
}

function normalizeOptions(current, changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
        throw new Error("options must be an object");
    }
    var next = clone(current);
    var key;

    Object.keys(changes).forEach(function(name) {
        if (name !== "cardsForRounds" && name !== "cardOptions" &&
            name !== "useTrump" && name !== "wildCount") {
            throw new Error("unsupported option: " + name);
        }
    });

    if (Object.prototype.hasOwnProperty.call(changes, "useTrump")) {
        if (typeof changes.useTrump !== "boolean") {
            throw new Error("useTrump must be a boolean");
        }
        next.useTrump = changes.useTrump;
    }

    if (Object.prototype.hasOwnProperty.call(changes, "wildCount")) {
        if (!isInteger(changes.wildCount) || changes.wildCount < 0 ||
            changes.wildCount > 100) {
            throw new Error("wildCount must be an integer from 0 to 100");
        }
        next.wildCount = changes.wildCount;
    }

    if (Object.prototype.hasOwnProperty.call(changes, "cardsForRounds")) {
        if (!Array.isArray(changes.cardsForRounds) ||
            changes.cardsForRounds.length < 1 ||
            changes.cardsForRounds.length > 30 ||
            !changes.cardsForRounds.every(function(value) {
                return isInteger(value) && value >= 0 && value <= 20;
            })) {
            throw new Error("cardsForRounds must contain 1-30 integer values from 0 to 20");
        }
        next.cardsForRounds = changes.cardsForRounds.slice();
    }

    if (Object.prototype.hasOwnProperty.call(changes, "cardOptions")) {
        var cardOptions = changes.cardOptions;
        if (!cardOptions || typeof cardOptions !== "object" || Array.isArray(cardOptions)) {
            throw new Error("cardOptions must be an object");
        }
        Object.keys(cardOptions).forEach(function(name) {
            if (name !== "colors" && name !== "numPerSuit") {
                throw new Error("unsupported card option: " + name);
            }
        });
        if (Object.prototype.hasOwnProperty.call(cardOptions, "colors")) {
            if (!Array.isArray(cardOptions.colors) ||
                cardOptions.colors.length < 1 ||
                cardOptions.colors.length > 24 ||
                !cardOptions.colors.every(validColor) ||
                new Set(cardOptions.colors.map(function(color) {
                    return color.toLowerCase();
                })).size !== cardOptions.colors.length) {
                throw new Error("colors must be 1-24 unique six-digit hex colors");
            }
            next.cardOptions.colors = cardOptions.colors.map(function(color) {
                return color.toLowerCase();
            });
        }
        if (Object.prototype.hasOwnProperty.call(cardOptions, "numPerSuit")) {
            if (!isInteger(cardOptions.numPerSuit) ||
                cardOptions.numPerSuit < 1 ||
                cardOptions.numPerSuit > 100) {
                throw new Error("numPerSuit must be an integer from 1 to 100");
            }
            next.cardOptions.numPerSuit = cardOptions.numPerSuit;
        }
    }

    if (calculateMaxPlayers(next) < MIN_PLAYERS) {
        throw new Error("the configured deck cannot deal the largest round to two players");
    }
    return next;
}

function createPlayer(playerId, role, userName) {
    return {
        playerId: playerId,
        publicId: crypto.randomBytes(16).toString("hex"),
        userName: userName || "Player",
        role: role || playerRole.PLAYER,
        status: playerStatus.CONNECTED,
        ready: false,
        readyAtDisconnect: false,
        removalApprovals: [],
        hand: [],
        bid: null,
        bidSubmitted: false,
        tricksWon: 0,
        score: 0,
        roundScore: 0,
        seat: null,
        cardSelected: null,
        disconnectedAt: null,
        removedAt: null,
        removalReason: null,
        joinRequested: false,
        joinApproved: false,
        joinApprovals: []
    };
}

function createGameEngine(engineOptions) {
    engineOptions = engineOptions || {};
    var now = engineOptions.now || Date.now;
    var random = engineOptions.random || Math.random;
    var gracePeriodMs = engineOptions.gracePeriodMs === undefined ?
        DEFAULT_GRACE_PERIOD_MS : engineOptions.gracePeriodMs;
    var trickRevealMs = engineOptions.trickRevealMs === undefined ?
        1500 : engineOptions.trickRevealMs;
    var gameOptions = normalizeOptions(clone(DEFAULT_OPTIONS), engineOptions.options || {});
    var maxPlayers = calculateMaxPlayers(gameOptions);
    var cardId = 0;
    var roundLeaderIndex = 0;
    var roundIndex = -1;
    var gamePlayerIds = [];
    var trickRevealId = 0;
    var pendingEvents = [];
    var state = {
        gameId: engineOptions.gameId || crypto.randomBytes(16).toString("hex"),
        phase: gameMode.LOBBY,
        round: 0,
        roundIndex: -1,
        roundSize: 0,
        currentTurn: null,
        leader: null,
        leadColor: null,
        participants: [],
        table: [],
        lastTrick: [],
        lastTrickWinner: null,
        trickReveal: false,
        trickRevealId: 0,
        trumpCard: null,
        deck: [],
        options: gameOptions,
        currentDealOptions: null,
        maxPlayers: maxPlayers,
        pendingMaxPlayers: null,
        zeroRound: false,
        lastResults: []
    };

    Object.defineProperties(state, {
        players: {
            enumerable: true,
            get: function() { return getPlayers(); }
        },
        spectators: {
            enumerable: true,
            get: function() { return getSpectators(); }
        }
    });

    function findParticipant(playerId) {
        return state.participants.filter(function(player) {
            return player.playerId === playerId;
        })[0] || null;
    }

    function queueEvent(type, data) {
        pendingEvents.push({ type: type, data: clone(data) });
    }

    function drainEvents() {
        return pendingEvents.splice(0, pendingEvents.length);
    }

    function getPlayers() {
        return state.participants.filter(function(player) {
            return player.role === playerRole.PLAYER && player.status !== playerStatus.REMOVED;
        });
    }

    function getActivePlayers() {
        return getPlayers().filter(function(player) {
            return player.status === playerStatus.CONNECTED;
        });
    }

    function getSpectators() {
        return state.participants.filter(function(player) {
            return player.role !== playerRole.PLAYER && player.status !== playerStatus.REMOVED;
        });
    }

    function gamePlayers() {
        return gamePlayerIds.map(findParticipant).filter(function(player) {
            return player && player.status !== playerStatus.REMOVED;
        });
    }

    function addPlayer(playerId, userName) {
        if (findParticipant(playerId)) {
            throw new Error("player already exists");
        }
        if (state.phase !== gameMode.LOBBY || getPlayers().length >= state.maxPlayers) {
            return addSpectator(playerId, userName);
        }
        var player = createPlayer(playerId, playerRole.PLAYER, userName);
        player.seat = getPlayers().length;
        state.participants.push(player);
        return player;
    }

    function addSpectator(playerId, userName) {
        if (findParticipant(playerId)) {
            throw new Error("participant already exists");
        }
        var spectator = createPlayer(playerId, playerRole.SPECTATOR, userName);
        state.participants.push(spectator);
        return spectator;
    }

    function addWaitingPlayer(playerId, userName) {
        var waiting = addSpectator(playerId, userName);
        waiting.role = playerRole.WAITING;
        return waiting;
    }

    function requestJoin(playerId) {
        var spectator = findParticipant(playerId);
        if (!spectator || spectator.role === playerRole.PLAYER ||
            spectator.status !== playerStatus.CONNECTED) {
            throw new Error("only connected spectators may request to join");
        }
        if (spectator.joinRequested) {
            throw new Error("spectator already has a join request");
        }
        spectator.joinRequested = true;
        spectator.joinApproved = state.phase === gameMode.LOBBY;
        spectator.joinApprovals = [];
        queueEvent("joinRequested", { userName: spectator.userName });
        if (state.phase === gameMode.LOBBY) {
            queueEvent("joinApproved", { userName: spectator.userName });
            promoteApprovedParticipants(getPlayers(), false);
        }
        return spectator;
    }

    function joinVoters() {
        var players = gamePlayerIds.length ? activeGamePlayers() : getPlayers();
        return players.filter(function(player) {
            return player.status === playerStatus.CONNECTED;
        });
    }

    function removalVoters(targetId) {
        var players = state.phase === gameMode.LOBBY ?
            getActivePlayers() : activeGamePlayers();
        return players.filter(function(player) {
            return player.playerId !== targetId &&
                player.status === playerStatus.CONNECTED;
        });
    }

    function requiredRemovalApprovals(target) {
        if (state.phase === gameMode.LOBBY) {
            return target.readyAtDisconnect ? 2 : 1;
        }
        return Math.max(2, Math.floor(removalVoters(target.playerId).length / 2) + 1);
    }

    function acceptJoinRequest(requesterId, spectatorId) {
        var requester = findParticipant(requesterId);
        var spectator = findParticipant(spectatorId);
        var voters = joinVoters();
        if (!requester || requester.role !== playerRole.PLAYER ||
            requester.status !== playerStatus.CONNECTED ||
            !voters.some(function(player) { return player.playerId === requesterId; })) {
            throw new Error("only connected active players may approve a join request");
        }
        if (!spectator || spectator.role === playerRole.PLAYER ||
            spectator.status !== playerStatus.CONNECTED || !spectator.joinRequested) {
            throw new Error("spectator does not have an active join request");
        }
        if (spectator.joinApproved) {
            throw new Error("spectator has already been approved to join");
        }
        if (spectator.joinApprovals.indexOf(requesterId) >= 0) {
            throw new Error("you have already accepted this join request");
        }
        spectator.joinApprovals.push(requesterId);
        var eligibleApprovals = spectator.joinApprovals.filter(function(id) {
            return voters.some(function(player) { return player.playerId === id; });
        }).length;
        var requiredApprovals = Math.floor(voters.length / 2) + 1;
        if (eligibleApprovals >= requiredApprovals) {
            spectator.joinApproved = true;
            queueEvent("joinApproved", {
                userName: spectator.userName,
                approvalCount: eligibleApprovals,
                requiredApprovals: requiredApprovals
            });
            if (state.phase === gameMode.LOBBY) {
                promoteApprovedParticipants(getPlayers(), false);
            }
        } else {
            queueEvent("joinApprovalRecorded", {
                userName: spectator.userName,
                approvalCount: eligibleApprovals,
                requiredApprovals: requiredApprovals
            });
        }
        return spectator;
    }

    function cancelJoinRequest(playerId) {
        var spectator = findParticipant(playerId);
        if (!spectator || spectator.role === playerRole.PLAYER ||
            !spectator.joinRequested) {
            throw new Error("spectator does not have a join request to cancel");
        }
        spectator.joinRequested = false;
        spectator.joinApproved = false;
        spectator.joinApprovals = [];
        queueEvent("joinRequestCanceled", { userName: spectator.userName });
        return spectator;
    }

    function setPlayerName(playerId, userName) {
        var player = findParticipant(playerId);
        if (!player || player.status === playerStatus.REMOVED) {
            throw new Error("participant was not found");
        }
        if (typeof userName !== "string" || userName.trim().length < 1 || userName.trim().length > 30) {
            throw new Error("username must be 1-30 characters");
        }
        player.userName = userName.trim();
        return player;
    }

    function setReady(playerId, ready) {
        var player = findParticipant(playerId);
        if (!player || player.role !== playerRole.PLAYER ||
            player.status !== playerStatus.CONNECTED || state.phase !== gameMode.LOBBY) {
            throw new Error("only connected lobby players may change readiness");
        }
        player.ready = typeof ready === "boolean" ? ready : !player.ready;
        player.readyAtDisconnect = false;
        queueEvent("playerReady", {
            userName: player.userName,
            ready: player.ready
        });
        return player;
    }

    function setPhase(phase) {
        if (Object.keys(gameMode).map(function(key) {
            return gameMode[key];
        }).indexOf(phase) < 0) {
            throw new Error("invalid game phase");
        }
        state.phase = phase;
        return state;
    }

    function makeDeck() {
        var cards = [];
        var dealOptions = state.currentDealOptions || state.options;
        var colors = dealOptions.cardOptions.colors;
        colors.forEach(function(color) {
            for (var number = 0; number < dealOptions.cardOptions.numPerSuit; number += 1) {
                cards.push({
                    id: "card-" + (++cardId),
                    type: "number",
                    color: color,
                    number: number
                });
            }
        });
        Object.keys(SPECIAL_CARDS).forEach(function(type) {
            for (var index = 0; index < SPECIAL_CARDS[type]; index += 1) {
                cards.push({
                    id: "card-" + (++cardId),
                    type: type,
                    color: "#000000",
                    number: -1
                });
            }
        });
        for (var wildIndex = 0; wildIndex < dealOptions.wildCount; wildIndex += 1) {
            cards.push({
                id: "card-" + (++cardId),
                type: "wild",
                color: null,
                number: null,
                configured: false
            });
        }
        for (var i = cards.length - 1; i > 0; i -= 1) {
            var swapIndex = Math.floor(random() * (i + 1));
            var card = cards[i];
            cards[i] = cards[swapIndex];
            cards[swapIndex] = card;
        }
        return cards;
    }

    function takeRandomCard(deck, predicate) {
        var indexes = [];
        deck.forEach(function(card, index) {
            if (!predicate || predicate(card)) {
                indexes.push(index);
            }
        });
        if (indexes.length === 0) {
            return null;
        }
        var selected = indexes[Math.floor(random() * indexes.length)];
        return deck.splice(selected, 1)[0];
    }

    function activeGamePlayers() {
        return gamePlayers().filter(function(player) {
            return player.role === playerRole.PLAYER;
        });
    }

    function setRoundLeader() {
        var players = activeGamePlayers();
        if (players.length === 0) {
            state.leader = null;
            state.currentTurn = null;
            return;
        }
        roundLeaderIndex = roundLeaderIndex % players.length;
        state.leader = players[roundLeaderIndex].playerId;
        state.currentTurn = state.leader;
    }

    function startNextRound() {
        roundIndex += 1;
        expireUnapprovedJoinRequests();
        if (roundIndex >= state.options.cardsForRounds.length) {
            finishGame();
            return state;
        }

        state.roundIndex = roundIndex;
        state.round = state.options.cardsForRounds[roundIndex];
        state.roundSize = state.round === 0 ? 1 : state.round;
        state.zeroRound = state.round === 0;
        state.phase = gameMode.BIDDING;
        state.table = [];
        state.lastTrick = [];
        state.lastTrickWinner = null;
        state.trickReveal = false;
        trickRevealId += 1;
        state.trickRevealId = trickRevealId;
        state.leadColor = null;
        state.currentDealOptions = clone(state.options);
        state.deck = makeDeck();
        state.trumpCard = null;
        promoteApprovedParticipants(gamePlayers(), true);
        var players = activeGamePlayers();

        players.forEach(function(player) {
            player.hand = [];
            player.bid = null;
            player.bidSubmitted = false;
            player.tricksWon = 0;
            player.roundScore = 0;
            player.cardSelected = null;
            for (var i = 0; i < state.roundSize; i += 1) {
                var dealt = takeRandomCard(state.deck);
                if (!dealt) {
                    throw new Error("configured deck ran out while dealing");
                }
                player.hand.push(dealt);
            }
        });
        if (state.currentDealOptions.useTrump) {
            state.trumpCard = takeRandomCard(state.deck, function(card) {
                return card.type === "number";
            });
            if (!state.trumpCard) {
                throw new Error("configured deck ran out of numbered cards for trump");
            }
        }
        setRoundLeader();
        var leader = findParticipant(state.leader);
        queueEvent("roundStarted", {
            round: state.round,
            roundIndex: state.roundIndex,
            leader: leader ? leader.userName : null
        });
        return state;
    }

    function startGame() {
        if (state.phase !== gameMode.LOBBY) {
            throw new Error("game can only start from the lobby");
        }
        var players = getActivePlayers();
        if (players.length < MIN_PLAYERS) {
            throw new Error("at least two connected players are required");
        }
        if (!players.every(function(player) { return player.ready; })) {
            throw new Error("all connected players must be ready");
        }
        gamePlayerIds = players.map(function(player) { return player.playerId; });
        players.forEach(function(player, index) {
            player.seat = index;
            player.score = 0;
            player.ready = false;
        });
        roundIndex = -1;
        roundLeaderIndex = Math.floor(random() * players.length);
        state.lastResults = [];
        queueEvent("gameStarted", {});
        return startNextRound();
    }

    function getPlayerOrThrow(playerId) {
        var player = findParticipant(playerId);
        if (!player || player.role !== playerRole.PLAYER ||
            player.status !== playerStatus.CONNECTED ||
            gamePlayerIds.indexOf(playerId) < 0) {
            throw new Error("player is not active in this game");
        }
        return player;
    }

    function finishBidding() {
        if (state.phase !== gameMode.BIDDING) {
            return false;
        }
        var players = activeGamePlayers();
        if (!players.every(function(player) { return player.bidSubmitted; })) {
            return false;
        }
        state.phase = gameMode.PLAYING;
        state.currentTurn = state.leader;
        players.forEach(function(player) {
            player.cardSelected = null;
        });
        queueEvent("biddingComplete", {
            round: state.round,
            roundSize: state.roundSize,
            totalBid: players.reduce(function(total, player) {
                return total + player.bid;
            }, 0)
        });
        return true;
    }

    function recordBid(playerId, bid) {
        var player = getPlayerOrThrow(playerId);
        if (state.phase !== gameMode.BIDDING) {
            throw new Error("bids are not being accepted");
        }
        if (!isInteger(bid) || bid < 0 || bid > state.roundSize) {
            throw new Error("bid must be an integer within the round's hand size");
        }
        player.bid = bid;
        player.bidSubmitted = true;
        finishBidding();
        return state;
    }

    function hasSuit(player, color) {
        return player.hand.some(function(card) {
            return (card.type === "number" ||
                card.type === "wild" && card.configured) && card.color === color;
        });
    }

    function setWild(playerId, cardId, color, number) {
        var player = getPlayerOrThrow(playerId);
        if (state.phase !== gameMode.BIDDING && state.phase !== gameMode.PLAYING) {
            throw new Error("wild cards can only be edited during an active round");
        }
        var selectedCardId = cardId && typeof cardId === "object" ? cardId.id : cardId;
        var card = player.hand.filter(function(item) {
            return item.id === selectedCardId;
        })[0];
        if (!card || card.type !== "wild") {
            throw new Error("wild card is not in this player's hand");
        }
        var dealOptions = state.currentDealOptions || state.options;
        if (!validColor(color) ||
            dealOptions.cardOptions.colors.indexOf(color.toLowerCase()) < 0) {
            throw new Error("wild card color must be selected from the current deck colors");
        }
        if (!isSafeInteger(number)) {
            throw new Error("wild card rank must be a safe integer");
        }
        card.color = color.toLowerCase();
        card.number = number;
        card.configured = true;
        return card;
    }

    function replaceTrump() {
        if (!state.currentDealOptions || !state.currentDealOptions.useTrump) {
            state.trumpCard = null;
            return;
        }
        state.trumpCard = takeRandomCard(state.deck, function(card) {
            return card.type === "number";
        });
    }

    function numberCard(card) {
        return card.type === "number" ||
            card.type === "wild" && card.configured &&
                validColor(card.color) && isSafeInteger(card.number);
    }

    function finishResolvedTrick() {
        var players = activeGamePlayers();
        if (players.every(function(player) { return player.hand.length === 0; })) {
            finishRound();
            return;
        }
        if (state.currentDealOptions && state.currentDealOptions.useTrump &&
            !state.trumpCard) {
            replaceTrump();
        }
        state.currentTurn = state.leader;
    }

    function resolveTrick() {
        var played = state.table.slice();
        var trumpColor = state.trumpCard && state.trumpCard.color;
        var eligible = played.filter(function(entry) {
            return numberCard(entry.card) && trumpColor &&
                entry.card.color === trumpColor;
        });
        if (eligible.length === 0 && state.leadColor) {
            eligible = played.filter(function(entry) {
                return numberCard(entry.card) && entry.card.color === state.leadColor;
            });
        }
        eligible.sort(function(left, right) {
            return right.card.number - left.card.number;
        });
        var winnerEntry = eligible[0] || null;
        var winner = winnerEntry ? findParticipant(winnerEntry.playerId) : null;
        state.lastTrick = played;
        state.lastTrickWinner = winner ? winner.playerId : null;
        queueEvent("trickComplete", {
            round: state.round,
            winner: winner ? winner.userName : null
        });

        if (winner) {
            winner.tricksWon += 1;
            winner.roundScore += TRICK_SCORE;
            played.forEach(function(entry) {
                if (entry.card.type === "plus") {
                    winner.roundScore += PLUS_BONUS;
                } else if (entry.card.type === "minus") {
                    winner.roundScore += MINUS_PENALTY;
                }
            });
            state.currentTurn = winner.playerId;
        } else {
            state.currentTurn = state.leader;
        }
        state.leader = state.currentTurn;
        state.table = [];
        state.leadColor = null;

        if (trickRevealMs > 0) {
            state.trickReveal = true;
            trickRevealId += 1;
            state.trickRevealId = trickRevealId;
            state.currentTurn = null;
        } else {
            finishResolvedTrick();
        }
        return state;
    }

    function completeTrickReveal(expectedId) {
        if (!state.trickReveal ||
            expectedId !== undefined && expectedId !== state.trickRevealId) {
            return false;
        }
        state.trickReveal = false;
        finishResolvedTrick();
        return true;
    }

    function finishRound() {
        var players = activeGamePlayers();
        players.forEach(function(player) {
            player.roundScore += player.bid === player.tricksWon ?
                EXACT_BID_BONUS : MISSED_BID_PENALTY;
            player.score += player.roundScore;
        });
        state.lastResults = players.map(function(player) {
            return {
                playerId: player.publicId,
                userName: player.userName,
                tricksWon: player.tricksWon,
                bid: player.bid,
                roundScore: player.roundScore,
                score: player.score
            };
        });
        queueEvent("roundComplete", {
            round: state.round,
            roundIndex: state.roundIndex + 1,
            results: state.lastResults
        });
        roundLeaderIndex = (roundLeaderIndex + 1) % Math.max(players.length, 1);
        startNextRound();
    }

    function finishGame() {
        var players = activeGamePlayers();
        state.phase = gameMode.END;
        state.lastResults = players.map(function(player) {
            return {
                playerId: player.publicId,
                userName: player.userName,
                tricksWon: player.tricksWon,
                bid: player.bid,
                roundScore: player.roundScore,
                score: player.score
            };
        }).sort(function(left, right) {
            return right.score - left.score;
        });
        queueEvent("gameEnded", { results: state.lastResults });
        players.forEach(function(player) {
            player.ready = false;
            player.hand = [];
            player.bid = null;
            player.bidSubmitted = false;
            player.cardSelected = null;
        });
        state.phase = gameMode.LOBBY;
        state.round = 0;
        state.roundIndex = -1;
        state.roundSize = 0;
        state.currentTurn = null;
        state.leader = null;
        state.zeroRound = false;
        state.trickReveal = false;
        trickRevealId += 1;
        state.trickRevealId = trickRevealId;
        state.trumpCard = null;
        state.deck = [];
        state.currentDealOptions = null;
        if (state.pendingMaxPlayers !== null) {
            state.maxPlayers = state.pendingMaxPlayers;
            state.pendingMaxPlayers = null;
        }
        gamePlayerIds = [];
        promoteWaitingPlayers(players);
    }

    function playCard(playerId, cardId) {
        var player = getPlayerOrThrow(playerId);
        if (state.phase !== gameMode.PLAYING) {
            throw new Error("cards are not being accepted");
        }
        if (state.trickReveal) {
            throw new Error("the completed trick is still being revealed");
        }
        if (state.currentTurn !== playerId) {
            throw new Error("it is not this player's turn");
        }
        var selectedCardId = cardId && typeof cardId === "object" ? cardId.id : cardId;
        var cardIndex = player.hand.findIndex(function(card) {
            return card.id === selectedCardId;
        });
        if (cardIndex < 0) {
            throw new Error("player does not own that card");
        }
        var card = player.hand[cardIndex];
        if (card.type === "wild" &&
            (!card.configured || !validColor(card.color) || !isSafeInteger(card.number))) {
            throw new Error("wild card must have a color and rank selected before it is played");
        }
        if (card.type === "wild" && state.table.some(function(entry) {
            return entry.card.type === "wild" &&
                entry.card.color === card.color && entry.card.number === card.number;
        })) {
            throw new Error("a wild with that color and rank has already been played this trick");
        }
        if (state.leadColor && numberCard(card) &&
            card.color !== state.leadColor && hasSuit(player, state.leadColor)) {
            throw new Error("player must follow the led color when possible");
        }
        player.hand.splice(cardIndex, 1);
        if (state.table.length === 0) {
            state.lastTrick = [];
            state.lastTrickWinner = null;
        }
        player.cardSelected = card;
        state.table.push({ playerId: playerId, card: card });

        if (numberCard(card) && !state.leadColor) {
            state.leadColor = card.color;
        } else if (card.type === "out") {
            if (state.trumpCard) {
                state.deck.push(state.trumpCard);
            }
            state.trumpCard = null;
        } else if (card.type === "change") {
            replaceTrump();
        }

        var players = activeGamePlayers();
        if (state.table.length === players.length) {
            resolveTrick();
        } else {
            var currentIndex = players.findIndex(function(item) {
                return item.playerId === playerId;
            });
            var next = null;
            for (var offset = 1; offset <= players.length; offset += 1) {
                var candidate = players[(currentIndex + offset) % players.length];
                if (candidate.hand.length > 0) {
                    next = candidate;
                    break;
                }
            }
            state.currentTurn = next ? next.playerId : null;
        }
        return state;
    }

    function disconnectPlayer(playerId) {
        var player = findParticipant(playerId);
        if (!player || player.status === playerStatus.REMOVED) {
            return null;
        }
        player.status = playerStatus.DISCONNECTED;
        player.disconnectedAt = now();
        player.readyAtDisconnect = state.phase === gameMode.LOBBY && player.ready;
        player.ready = false;
        queueEvent("participantDisconnected", { userName: player.userName });
        return player;
    }

    function reconnectPlayer(playerId) {
        var player = findParticipant(playerId);
        if (!player || player.status === playerStatus.REMOVED) {
            return null;
        }
        player.status = playerStatus.CONNECTED;
        player.disconnectedAt = null;
        player.readyAtDisconnect = false;
        player.removalApprovals = [];
        queueEvent("participantReconnected", { userName: player.userName });
        return player;
    }

    function removalEligibility(requesterId, targetId) {
        var requester = findParticipant(requesterId);
        var target = findParticipant(targetId);
        if (!requester || requester.role !== playerRole.PLAYER ||
            requester.status !== playerStatus.CONNECTED) {
            return { eligible: false, reason: "only connected players may remove a player" };
        }
        if (!target || target.role !== playerRole.PLAYER ||
            target.status !== playerStatus.DISCONNECTED) {
            return { eligible: false, reason: "target is not disconnected" };
        }
        if (state.phase === gameMode.LOBBY) {
            if (target.readyAtDisconnect && getActivePlayers().filter(function(player) {
                return player.playerId !== targetId;
            }).length < 2) {
                return {
                    eligible: false,
                    reason: "two connected players besides the ready player are required"
                };
            }
            return { eligible: true, reason: "disconnected player removed from lobby" };
        }
        if (now() - target.disconnectedAt < gracePeriodMs) {
            return { eligible: false, reason: "disconnect grace period has not elapsed" };
        }
        if (state.phase === gameMode.BIDDING && !target.bidSubmitted &&
            activeGamePlayers().every(function(player) {
                return player.playerId === target.playerId || player.bidSubmitted;
            })) {
            return { eligible: true, reason: "disconnected bidder blocks bidding" };
        }
        if (state.phase === gameMode.PLAYING && state.currentTurn === target.playerId) {
            return { eligible: true, reason: "disconnected player owns the turn" };
        }
        return { eligible: false, reason: "player is not blocking the current phase" };
    }

    function removePlayer(requesterId, targetId, reason) {
        var eligibility = removalEligibility(requesterId, targetId);
        if (!eligibility.eligible) {
            throw new Error(eligibility.reason);
        }
        var target = findParticipant(targetId);
        var needsVote = state.phase !== gameMode.LOBBY || target.readyAtDisconnect;
        if (needsVote) {
            var eligibleVoters = removalVoters(targetId);
            if (!eligibleVoters.some(function(player) {
                return player.playerId === requesterId;
            })) {
                throw new Error("only connected active players may vote to remove a player");
            }
            if (target.removalApprovals.indexOf(requesterId) >= 0) {
                throw new Error("you have already voted to remove this player");
            }
            target.removalApprovals.push(requesterId);
            var approvalCount = target.removalApprovals.filter(function(id) {
                return eligibleVoters.some(function(player) {
                    return player.playerId === id;
                });
            }).length;
            var requiredApprovals = requiredRemovalApprovals(target);
            if (approvalCount < requiredApprovals) {
                queueEvent("removalVoteRecorded", {
                    userName: target.userName,
                    approvalCount: approvalCount,
                    requiredApprovals: requiredApprovals
                });
                return target;
            }
        }
        target.status = playerStatus.REMOVED;
        target.removedAt = now();
        target.removalReason = reason || eligibility.reason;
        target.removalApprovals = [];
        queueEvent("participantRemoved", { userName: target.userName });
        var targetIndex = gamePlayerIds.indexOf(targetId);
        gamePlayerIds = gamePlayerIds.filter(function(id) { return id !== targetId; });
        gamePlayerIds.forEach(function(id, index) {
            var player = findParticipant(id);
            if (player) {
                player.seat = index;
            }
        });
        if (state.phase === gameMode.LOBBY) {
            promoteApprovedParticipants(getPlayers(), false);
        }
        if (state.phase === gameMode.PLAYING && state.currentTurn === targetId) {
            var remaining = activeGamePlayers();
            var next = null;
            for (var offset = 0; offset < remaining.length; offset += 1) {
                var candidate = remaining[(targetIndex + offset) % remaining.length];
                if (candidate.hand.length > 0) {
                    next = candidate;
                    break;
                }
            }
            state.currentTurn = next ? next.playerId : null;
            state.leader = state.currentTurn;
            if (remaining.length > 0 && state.table.length === remaining.length) {
                resolveTrick();
            }
        }
        finishBidding();
        return target;
    }

    function makeSpectator(requesterId, targetId) {
        var requester = findParticipant(requesterId);
        var target = findParticipant(targetId || requesterId);
        if (state.phase !== gameMode.LOBBY || !requester ||
            requester.role !== playerRole.PLAYER ||
            requester.status !== playerStatus.CONNECTED) {
            throw new Error("only connected lobby players may change player roles");
        }
        if (!target || target.role !== playerRole.PLAYER ||
            target.status !== playerStatus.CONNECTED) {
            throw new Error("target is not a connected lobby player");
        }
        if (target.playerId !== requesterId) {
            var readyPlayers = getActivePlayers().filter(function(player) {
                return player.ready;
            });
            if (readyPlayers.length < MIN_PLAYERS ||
                target.ready && readyPlayers.length <= MIN_PLAYERS) {
                throw new Error(
                    "at least two players must remain ready after changing another player's role"
                );
            }
        }
        target.role = playerRole.SPECTATOR;
        target.ready = false;
        target.readyAtDisconnect = false;
        target.seat = null;
        target.removalApprovals = [];
        queueEvent("participantDemoted", {
            userName: target.userName,
            requesterName: requester.userName
        });
        promoteApprovedParticipants(getPlayers(), false);
        return target;
    }

    function substituteSpectator(spectatorId, targetId, approverIds) {
        var spectator = findParticipant(spectatorId);
        var target = findParticipant(targetId);
        var activePlayers = activeGamePlayers().filter(function(player) {
            return player.playerId !== targetId;
        });
        var uniqueApprovals = (approverIds || []).filter(function(id, index, list) {
            return list.indexOf(id) === index &&
                activePlayers.some(function(player) { return player.playerId === id; });
        });
        if (!spectator || spectator.role === playerRole.PLAYER ||
            spectator.status !== playerStatus.CONNECTED || !target ||
            target.status !== playerStatus.REMOVED) {
            throw new Error("spectator substitution is not available");
        }
        if (uniqueApprovals.length <= activePlayers.length / 2) {
            throw new Error("a majority of active players must approve substitution");
        }
        spectator.role = playerRole.PLAYER;
        spectator.seat = target.seat;
        spectator.hand = target.hand.slice();
        spectator.bid = target.bid;
        spectator.bidSubmitted = target.bidSubmitted;
        spectator.tricksWon = target.tricksWon;
        spectator.score = target.score;
        spectator.roundScore = target.roundScore;
        var targetIndex = gamePlayerIds.indexOf(targetId);
        if (targetIndex >= 0) {
            gamePlayerIds[targetIndex] = spectatorId;
        }
        return spectator;
    }

    function averageScore(players) {
        if (!players.length) {
            return 0;
        }
        return Math.round(players.reduce(function(total, player) {
            return total + player.score;
        }, 0) / players.length);
    }

    function promoteApprovedParticipants(scorePlayers, intoCurrentGame) {
        if (state.phase !== gameMode.LOBBY && !intoCurrentGame) {
            return;
        }
        var playersForAverage = scorePlayers || (gamePlayerIds.length ?
            gamePlayers() : getPlayers());
        var joiningScore = averageScore(playersForAverage);
        var playerCount = getPlayers().length;
        state.participants.some(function(player) {
            if (playerCount >= state.maxPlayers) {
                return true;
            }
            if (player.role === playerRole.PLAYER ||
                player.status !== playerStatus.CONNECTED ||
                !player.joinRequested || !player.joinApproved) {
                return false;
            }
            player.role = playerRole.PLAYER;
            player.seat = intoCurrentGame ? gamePlayerIds.length : playerCount;
            player.ready = false;
            player.hand = [];
            player.bid = null;
            player.bidSubmitted = false;
            player.tricksWon = 0;
            player.roundScore = 0;
            player.score = joiningScore;
            player.cardSelected = null;
            player.joinRequested = false;
            player.joinApproved = false;
            player.joinApprovals = [];
            if (intoCurrentGame) {
                gamePlayerIds.push(player.playerId);
            }
            playerCount += 1;
            queueEvent("participantPromoted", { userName: player.userName });
            return false;
        });
    }

    function promoteWaitingPlayers(scorePlayers) {
        if (state.phase === gameMode.LOBBY) {
            promoteApprovedParticipants(scorePlayers, false);
        }
    }

    function expireUnapprovedJoinRequests() {
        state.participants.forEach(function(player) {
            if (player.role !== playerRole.PLAYER &&
                player.joinRequested && !player.joinApproved) {
                player.joinRequested = false;
                player.joinApprovals = [];
                queueEvent("joinRequestExpired", { userName: player.userName });
            }
        });
    }

    function updateOptions(changes) {
        var next = normalizeOptions(state.options, changes);
        var nextMaxPlayers = calculateMaxPlayers(next);
        var activeGame = state.phase !== gameMode.LOBBY;
        if (activeGame) {
            if (gamePlayers().length > nextMaxPlayers) {
                throw new Error("new options cannot reduce the player limit below the active roster");
            }
            var dealOptions = state.currentDealOptions || state.options;
            for (var index = 0; index <= state.roundIndex; index += 1) {
                if (next.cardsForRounds[index] !== dealOptions.cardsForRounds[index]) {
                    throw new Error("current and completed round sizes cannot be changed during a game");
                }
            }
            if (next.cardsForRounds.length <= state.roundIndex) {
                throw new Error("options must retain the current round");
            }
            state.options = next;
            state.pendingMaxPlayers = nextMaxPlayers;
        } else {
            if (getPlayers().length > nextMaxPlayers) {
                throw new Error("new options would put more players in the lobby than the player limit");
            }
            state.options = next;
            state.maxPlayers = nextMaxPlayers;
            state.pendingMaxPlayers = null;
            promoteWaitingPlayers(getPlayers());
        }
        queueEvent("optionsChanged", {
            cardsForRounds: next.cardsForRounds,
            colorCount: next.cardOptions.colors.length,
            numPerSuit: next.cardOptions.numPerSuit,
            useTrump: next.useTrump,
            wildCount: next.wildCount,
            maxPlayers: state.maxPlayers,
            nextMaxPlayers: activeGame ? nextMaxPlayers : state.maxPlayers
        });
        return getRules();
    }

    function getRules() {
        return {
            minPlayers: MIN_PLAYERS,
            maxPlayers: state.maxPlayers,
            nextMaxPlayers: state.pendingMaxPlayers === null ?
                state.maxPlayers : state.pendingMaxPlayers,
            options: clone(state.options),
            currentRound: state.round,
            roundIndex: state.roundIndex
        };
    }

    function getUserList(viewerId) {
        var voters = joinVoters();
        var requiredApprovals = voters.length ?
            Math.floor(voters.length / 2) + 1 : 0;
        return state.participants.filter(function(player) {
            return player.status !== playerStatus.REMOVED;
        }).map(function(player) {
            var approvalCount = player.joinApprovals.filter(function(id) {
                return voters.some(function(voter) { return voter.playerId === id; });
            }).length;
            var item = {
                id: player.publicId,
                userName: player.userName,
                role: player.role,
                status: player.status,
                ready: player.ready,
                wasReadyAtDisconnect: player.readyAtDisconnect,
                removalApprovalCount: player.removalApprovals.filter(function(id) {
                    return removalVoters(player.playerId).some(function(voter) {
                        return voter.playerId === id && voter.playerId !== player.playerId;
                    });
                }).length,
                removalApprovalRequired: requiredRemovalApprovals(player),
                removalAcceptedByViewer: viewerId ?
                    player.removalApprovals.indexOf(viewerId) >= 0 &&
                        removalVoters(player.playerId).some(function(voter) {
                            return voter.playerId === viewerId;
                        }) :
                    false,
                bidSubmitted: player.bidSubmitted,
                color: player.status === playerStatus.DISCONNECTED ? "#ff0000" :
                    player.role === playerRole.PLAYER ? "#ffffff" : "#444444",
                score: player.score +
                    (state.phase === gameMode.BIDDING || state.phase === gameMode.PLAYING ?
                        player.roundScore : 0),
                tricksWon: player.tricksWon,
                bid: state.phase === gameMode.BIDDING && player.playerId !== viewerId ?
                    null : player.bid,
                cardsLeft: player.hand.length,
                cardSelected: player.cardSelected,
                joinRequested: player.joinRequested,
                joinApproved: player.joinApproved,
                joinApprovalCount: approvalCount,
                joinApprovalRequired: requiredApprovals,
                joinAcceptedByViewer: viewerId ?
                    player.joinApprovals.indexOf(viewerId) >= 0 : false
            };
            if (state.zeroRound && state.phase === gameMode.BIDDING &&
                player.playerId !== viewerId && player.hand.length > 0) {
                item.faceUpCard = player.hand[0];
            }
            return item;
        });
    }

    function getClientState(viewerId) {
        var viewer = findParticipant(viewerId);
        var currentPlayer = findParticipant(state.currentTurn);
        var leaderPlayer = findParticipant(state.leader);
        return {
            gameId: state.gameId,
            phase: state.phase,
            round: state.round,
            roundIndex: state.roundIndex,
            roundSize: state.roundSize,
            zeroRound: state.zeroRound,
            currentTurn: currentPlayer ? currentPlayer.publicId : null,
            leader: leaderPlayer ? leaderPlayer.publicId : null,
            leadColor: state.leadColor,
            trumpCard: state.trumpCard,
            table: state.table.map(function(entry) {
                var player = findParticipant(entry.playerId);
                return {
                    playerId: player ? player.publicId : null,
                    card: entry.card
                };
            }),
            lastTrick: state.lastTrick.map(function(entry) {
                var player = findParticipant(entry.playerId);
                return {
                    playerId: player ? player.publicId : null,
                    card: entry.card
                };
            }),
            lastTrickWinner: (function() {
                var winner = findParticipant(state.lastTrickWinner);
                return winner ? winner.publicId : null;
            }()),
            trickReveal: state.trickReveal,
            players: getUserList(viewerId),
            self: viewer ? {
                playerId: viewer.publicId,
                userName: viewer.userName,
                role: viewer.role,
                status: viewer.status,
                ready: viewer.ready,
                hand: state.zeroRound && state.phase === gameMode.BIDDING ? [] : viewer.hand.slice(),
                bid: viewer.bid,
                bidSubmitted: viewer.bidSubmitted,
                score: viewer.score,
                tricksWon: viewer.tricksWon
            } : null,
            options: clone(state.options),
            dealColors: (state.currentDealOptions || state.options).cardOptions.colors.slice(),
            maxPlayers: state.maxPlayers,
            nextMaxPlayers: state.pendingMaxPlayers === null ?
                state.maxPlayers : state.pendingMaxPlayers,
            lastResults: state.lastResults.slice()
        };
    }

    function findPlayerByPublicId(publicId) {
        return state.participants.filter(function(player) {
            return player.publicId === publicId && player.status !== playerStatus.REMOVED;
        })[0] || null;
    }

    function getTrickWinner() {
        var trumpColor = state.trumpCard && state.trumpCard.color;
        var candidates = state.table.filter(function(entry) {
            return numberCard(entry.card) && trumpColor &&
                entry.card.color === trumpColor;
        });
        if (candidates.length === 0 && state.leadColor) {
            candidates = state.table.filter(function(entry) {
                return numberCard(entry.card) && entry.card.color === state.leadColor;
            });
        }
        candidates.sort(function(left, right) {
            return right.card.number - left.card.number;
        });
        return candidates.length ? candidates[0].playerId : null;
    }

    function endGame() {
        if (state.phase === gameMode.LOBBY) {
            return state;
        }
        finishGame();
        return state;
    }

    return {
        state: state,
        addPlayer: addPlayer,
        addSpectator: addSpectator,
        addWaitingPlayer: addWaitingPlayer,
        getPlayers: getPlayers,
        getActivePlayers: getActivePlayers,
        getSpectators: getSpectators,
        getPlayerById: findParticipant,
        getPlayerByPublicId: findPlayerByPublicId,
        setPlayerName: setPlayerName,
        setReady: setReady,
        makeSpectator: makeSpectator,
        setPhase: setPhase,
        startGame: startGame,
        startRound: startNextRound,
        recordBid: recordBid,
        playCard: playCard,
        recordCard: playCard,
        completeTrickReveal: completeTrickReveal,
        getTrickWinner: getTrickWinner,
        disconnectPlayer: disconnectPlayer,
        reconnectPlayer: reconnectPlayer,
        removalEligibility: removalEligibility,
        removePlayer: removePlayer,
        substituteSpectator: substituteSpectator,
        requestJoin: requestJoin,
        acceptJoinRequest: acceptJoinRequest,
        cancelJoinRequest: cancelJoinRequest,
        setWild: setWild,
        updateOptions: updateOptions,
        getRules: getRules,
        getUserList: getUserList,
        getClientState: getClientState,
        endGame: endGame,
        drainEvents: drainEvents,
        gameStart: startGame,
        gameEnd: endGame
    };
}

module.exports = {
    gameMode: gameMode,
    playerRole: playerRole,
    playerStatus: playerStatus,
    defaultOptions: clone(DEFAULT_OPTIONS),
    calculateMaxPlayers: calculateMaxPlayers,
    normalizeOptions: normalizeOptions,
    createGameEngine: createGameEngine
};
