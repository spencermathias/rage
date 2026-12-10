var expect = require("chai").expect;
var engineModule = require("../server/rageGameEngine");

function createEngine(options) {
    return engineModule.createGameEngine(Object.assign({
        gameId: "test-game",
        random: function() { return 0; },
        trickRevealMs: 0,
        options: {
            cardsForRounds: [1],
            cardOptions: {
                colors: ["#ff0000", "#0000ff"],
                numPerSuit: 2
            }
        }
    }, options || {}));
}

function addReadyPlayers(engine, names) {
    var players = names.map(function(name) {
        return engine.addPlayer(name + "-private-credential", name);
    });
    players.forEach(function(player) {
        engine.setReady(player.playerId, true);
    });
    engine.startGame();
    return players;
}

describe("RAGE game engine", function() {
    it("derives an integer player limit from the configured deck and largest round", function() {
        expect(engineModule.calculateMaxPlayers({
            cardsForRounds: [10, 5, 0],
            cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 20 }
        })).to.equal(3);
        expect(engineModule.calculateMaxPlayers({
            cardsForRounds: [0, 0],
            cardOptions: { colors: ["#ff0000"], numPerSuit: 8 }
        })).to.equal(7);
        expect(engineModule.calculateMaxPlayers({
            cardsForRounds: [10],
            useTrump: false,
            cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 20 }
        })).to.equal(4);
        expect(function() {
            createEngine({
                options: {
                    cardsForRounds: [3],
                    cardOptions: { colors: ["#ff0000"], numPerSuit: 2 }
                }
            });
        }).to.throw("configured deck cannot deal");
    });

    it("keeps reconnect credentials out of every public player and game snapshot", function() {
        var engine = createEngine();
        var first = engine.addPlayer("private-reconnect-token-one", "Alice");
        var second = engine.addPlayer("private-reconnect-token-two", "Bob");
        var snapshot = JSON.stringify(engine.getClientState(first.playerId));

        expect(first.publicId).not.to.equal(first.playerId);
        expect(second.publicId).not.to.equal(second.playerId);
        expect(snapshot).not.to.contain(first.playerId);
        expect(snapshot).not.to.contain(second.playerId);
        expect(engine.getPlayerByPublicId(first.publicId)).to.equal(first);
        expect(engine.getUserList(first.playerId)[0].id).to.equal(first.publicId);
    });

    it("enforces the capacity without promoting unapproved spectators when options expand", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
            }
        });
        var first = engine.addPlayer("first");
        var second = engine.addPlayer("second");
        var waiting = engine.addPlayer("waiting");

        expect(first.role).to.equal(engineModule.playerRole.PLAYER);
        expect(second.role).to.equal(engineModule.playerRole.PLAYER);
        expect(waiting.role).to.equal(engineModule.playerRole.SPECTATOR);
        expect(engine.getRules().maxPlayers).to.equal(2);
        expect(function() {
            engine.updateOptions({
                cardsForRounds: [2],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 2 }
            });
        }).to.throw("cannot deal the largest round");
        engine.updateOptions({
            cardsForRounds: [1],
            cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
        });

        expect(engine.getRules().maxPlayers).to.equal(5);
        expect(waiting.role).to.equal(engineModule.playerRole.SPECTATOR);
        expect(engine.drainEvents().map(function(event) { return event.type; }))
            .to.deep.equal(["optionsChanged"]);
    });

    it("reserves a numbered card for trump when dealing at the maximum player count", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);

        expect(engine.getRules().maxPlayers).to.equal(players.length);
        expect(engine.state.trumpCard).to.be.an("object");
        expect(engine.state.trumpCard.type).to.equal("number");
        expect(engine.state.deck).to.have.length.greaterThan(0);
    });

    it("does not promote a waiting participant while the lobby is already full", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
            }
        });
        engine.addPlayer("first", "First");
        engine.addPlayer("second", "Second");
        var waiting = engine.addPlayer("waiting", "Waiting");

        engine.updateOptions({ cardsForRounds: [1] });
        expect(waiting.role).to.equal(engineModule.playerRole.SPECTATOR);
    });

    it("queues disconnect and reconnect activity without exposing private player ids", function() {
        var engine = createEngine();
        var player = engine.addPlayer("private-token", "Returning");

        engine.disconnectPlayer(player.playerId);
        var disconnected = engine.drainEvents();
        expect(disconnected).to.deep.equal([{
            type: "participantDisconnected",
            data: { userName: "Returning" }
        }]);
        engine.reconnectPlayer(player.playerId);
        var reconnected = engine.drainEvents();
        expect(reconnected).to.deep.equal([{
            type: "participantReconnected",
            data: { userName: "Returning" }
        }]);
        expect(JSON.stringify(disconnected.concat(reconnected))).not.to.contain("private-token");
    });

    it("rejects malformed options without changing the configured rules", function() {
        var engine = createEngine();
        var originalOptions = JSON.stringify(engine.state.options);
        [
            null,
            { unsupported: true },
            { cardsForRounds: [] },
            { cardsForRounds: [1.5] },
            { cardsForRounds: [21] },
            { cardOptions: null },
            { cardOptions: { unsupported: true } },
            { cardOptions: { colors: [] } },
            { cardOptions: { colors: ["not-a-color"] } },
            { cardOptions: { colors: ["#ffffff", "#FFFFFF"] } },
            { cardOptions: { numPerSuit: 0 } }
        ].forEach(function(options) {
            expect(function() { engine.updateOptions(options); }).to.throw();
        });
        expect(JSON.stringify(engine.state.options)).to.equal(originalOptions);
    });

    it("requires connected lobby players to be ready before dealing and exposes round options", function() {
        var engine = createEngine();
        var first = engine.addPlayer("first");
        var second = engine.addPlayer("second");
        engine.setReady(first.playerId, true);

        expect(function() { engine.startGame(); }).to.throw("all connected players must be ready");
        engine.setReady(second.playerId, true);
        engine.startGame();
        expect(engine.state.phase).to.equal(engineModule.gameMode.BIDDING);
        expect(engine.state.roundSize).to.equal(1);
        expect(first.hand).to.have.length(1);
        expect(second.hand).to.have.length(1);
        var oldColors = engine.state.currentDealOptions.cardOptions.colors.slice();
        engine.updateOptions({
            cardsForRounds: [1, 1],
            cardOptions: { colors: ["#ff0000", "#0000ff", "#00ff00"], numPerSuit: 2 },
            useTrump: false,
            wildCount: 3
        });
        expect(engine.state.currentDealOptions.cardOptions.colors).to.deep.equal(oldColors);
        expect(engine.state.currentDealOptions.useTrump).to.equal(true);
        expect(engine.state.currentDealOptions.wildCount).to.equal(2);
        expect(engine.state.options.useTrump).to.equal(false);
        expect(engine.state.options.wildCount).to.equal(3);
        expect(engine.getRules().nextMaxPlayers).to.equal(6);
        var leader = engine.getPlayerById(engine.state.leader);
        var follower = [first, second].filter(function(player) {
            return player !== leader;
        })[0];
        leader.hand = [{
            id: "current-round-high",
            type: "number",
            color: oldColors[0],
            number: 1
        }];
        follower.hand = [{
            id: "current-round-low",
            type: "number",
            color: oldColors[0],
            number: 0
        }];
        engine.recordBid(leader.playerId, 0);
        engine.recordBid(follower.playerId, 0);
        engine.playCard(leader.playerId, "current-round-high");
        engine.playCard(follower.playerId, "current-round-low");
        expect(engine.state.roundIndex).to.equal(1);
        expect(engine.state.currentDealOptions.useTrump).to.equal(false);
        expect(engine.state.currentDealOptions.wildCount).to.equal(3);
        expect(engine.state.currentDealOptions.cardOptions.colors)
            .to.deep.equal(["#ff0000", "#0000ff", "#00ff00"]);
        expect(engine.state.trumpCard).to.equal(null);
        engine.endGame();
        expect(engine.getRules().maxPlayers).to.equal(6);
        expect(engine.state.pendingMaxPlayers).to.equal(null);
    });

    it("keeps bids private, allows revisions, then reveals them when bidding locks", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second"]);

        engine.recordBid(players[0].playerId, 0);
        var firstBidStatus = engine.getUserList(players[1].playerId).filter(function(player) {
            return player.id === players[0].publicId;
        })[0];
        expect(firstBidStatus.bid).to.equal(null);
        expect(firstBidStatus.bidSubmitted).to.equal(true);

        engine.recordBid(players[0].playerId, 1);
        expect(players[0].bid).to.equal(1);
        expect(engine.getUserList(players[1].playerId).filter(function(player) {
            return player.id === players[0].publicId;
        })[0].bid).to.equal(null);

        engine.recordBid(players[1].playerId, 0);
        expect(engine.state.phase).to.equal("playing");
        expect(engine.getUserList(players[1].playerId).filter(function(player) {
            return player.id === players[0].publicId;
        })[0].bid).to.equal(1);
    });

    it("rejects future settings that would put the active roster above the next player cap", function() {
        var engine = createEngine({
        options: {
            cardsForRounds: [1, 1],
            cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
        }
        });
        var players = addReadyPlayers(engine, ["first", "second", "third"]);
        expect(function() {
        engine.updateOptions({
            cardsForRounds: [1, 1],
            cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
        });
        }).to.throw("below the active roster");
        expect(engine.state.options.cardOptions.colors).to.have.length(2);
        expect(engine.state.currentDealOptions.cardOptions.colors).to.have.length(2);
        expect(players).to.have.length(3);
    });

    it("shows trick points immediately and holds the completed trick until revealed", function() {
        var engine = createEngine({
            trickRevealMs: 1500,
            options: {
                cardsForRounds: [2],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);
        players[0].hand = [
            { id: "first-lead", type: "number", color: "#ff0000", number: 2 },
            { id: "first-next", type: "number", color: "#ff0000", number: 0 }
        ];
        players[1].hand = [
            { id: "second-follow", type: "number", color: "#ff0000", number: 1 },
            { id: "second-next", type: "number", color: "#ff0000", number: 0 }
        ];
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.playCard(players[0].playerId, "first-lead");
        engine.playCard(players[1].playerId, "second-follow");

        expect(engine.state.trickReveal).to.equal(true);
        expect(engine.state.lastTrick).to.have.length(2);
        expect(engine.state.lastTrickWinner).to.equal(players[0].playerId);
        expect(engine.state.currentTurn).to.equal(null);
        expect(engine.getUserList(players[0].playerId).filter(function(player) {
            return player.id === players[0].publicId;
        })[0].score).to.equal(1);
        expect(players[0].score).to.equal(0);
        expect(function() {
            engine.playCard(players[0].playerId, "first-next");
        }).to.throw("still being revealed");

        expect(engine.completeTrickReveal(engine.state.trickRevealId + 1)).to.equal(false);
        expect(engine.completeTrickReveal(engine.state.trickRevealId)).to.equal(true);
        expect(engine.state.trickReveal).to.equal(false);
        expect(engine.state.currentTurn).to.equal(players[0].playerId);
    });

    it("supports configurable wild cards that establish suit and reject duplicate trick values", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [2],
                wildCount: 2,
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);
        expect(engine.state.options.wildCount).to.equal(2);
        players[0].hand = [
            { id: "wild-first", type: "wild", configured: false },
            { id: "wild-high", type: "wild", configured: false },
            { id: "first-next", type: "number", color: "#ff0000", number: 0 }
        ];
        players[1].hand = [
            { id: "wild-second", type: "wild", configured: false },
            { id: "off-suit", type: "number", color: "#0000ff", number: 2 },
            { id: "follow", type: "number", color: "#ff0000", number: 1 }
        ];
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.setWild(players[0].playerId, "wild-first", "#ff0000", -5);
        engine.setWild(players[0].playerId, "wild-high", "#0000ff", Number.MAX_SAFE_INTEGER);
        engine.setWild(players[1].playerId, "wild-second", "#ff0000", -5);
        expect(players[0].hand.filter(function(card) {
            return card.id === "wild-high";
        })[0].number).to.equal(Number.MAX_SAFE_INTEGER);
        engine.playCard(players[0].playerId, "wild-first");

        expect(engine.state.leadColor).to.equal("#ff0000");
        expect(function() {
            engine.playCard(players[1].playerId, "off-suit");
        }).to.throw("must follow");
        expect(function() {
            engine.playCard(players[1].playerId, "wild-second");
        }).to.throw("already been played this trick");
        expect(function() {
            engine.setWild(players[1].playerId, "wild-second", "#ff0000", 1.5);
        }).to.throw("safe integer");
        engine.playCard(players[1].playerId, "follow");
        expect(engine.state.trickReveal).to.equal(false);
    });

    it("promotes a spectator at the next round after they request to rejoin", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1, 1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);
        var spectator = engine.addSpectator("spectator-token", "Spectator");
        engine.requestJoin(spectator.playerId);
        expect(spectator.joinApproved).to.equal(false);
        expect(spectator.role).to.equal(engineModule.playerRole.SPECTATOR);
        engine.acceptJoinRequest(players[0].playerId, spectator.playerId);
        expect(spectator.joinApproved).to.equal(false);
        engine.acceptJoinRequest(players[1].playerId, spectator.playerId);
        expect(spectator.joinApproved).to.equal(true);

        players[0].hand = [{ id: "round-one-high", type: "number", color: "#ff0000", number: 2 }];
        players[1].hand = [{ id: "round-one-low", type: "number", color: "#ff0000", number: 1 }];
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.playCard(players[0].playerId, "round-one-high");
        engine.playCard(players[1].playerId, "round-one-low");

        expect(spectator.role).to.equal(engineModule.playerRole.PLAYER);
        expect(spectator.score).to.equal(Math.round(
            (players[0].score + players[1].score) / 2
        ));
        expect(spectator.roundScore).to.equal(0);
        expect(spectator.tricksWon).to.equal(0);
    });

    it("keeps an approved spectator queued at capacity and admits them when the cap expands", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1, 1],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);
        var spectator = engine.addSpectator("queued-token", "Queued");
        engine.requestJoin(spectator.playerId);
        engine.acceptJoinRequest(players[0].playerId, spectator.playerId);
        engine.acceptJoinRequest(players[1].playerId, spectator.playerId);
        players[0].hand = [{ id: "high", type: "number", color: "#ff0000", number: 2 }];
        players[1].hand = [{ id: "low", type: "number", color: "#ff0000", number: 1 }];
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.playCard(players[0].playerId, "high");
        engine.playCard(players[1].playerId, "low");

        expect(spectator.role).to.equal(engineModule.playerRole.SPECTATOR);
        expect(spectator.joinApproved).to.equal(true);
        engine.updateOptions({
            cardsForRounds: [1, 1],
            cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
        });
        engine.endGame();
        expect(spectator.role).to.equal(engineModule.playerRole.PLAYER);
        expect(spectator.score).to.equal(Math.round(
            (players[0].score + players[1].score) / 2
        ));
        expect(spectator.roundScore).to.equal(0);
        expect(spectator.tricksWon).to.equal(0);
    });

    it("promotes a requesting spectator when the game ends", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second"]);
        var spectator = engine.addSpectator("last-round-token", "Last round");
        engine.requestJoin(spectator.playerId);
        engine.acceptJoinRequest(players[0].playerId, spectator.playerId);
        engine.acceptJoinRequest(players[1].playerId, spectator.playerId);
        players[0].hand = [{ id: "last-high", type: "number", color: "#ff0000", number: 1 }];
        players[1].hand = [{ id: "last-low", type: "number", color: "#ff0000", number: 0 }];
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.playCard(players[0].playerId, "last-high");
        engine.playCard(players[1].playerId, "last-low");

        expect(engine.state.phase).to.equal("lobby");
        expect(spectator.joinRequested).to.equal(false);
        expect(spectator.role).to.equal(engineModule.playerRole.PLAYER);
    });

    it("hides a player's card during a zero-card bidding round only", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [0],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 4 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second", "third"]);
        var firstView = engine.getClientState(players[0].playerId);

        expect(firstView.self.hand).to.deep.equal([]);
        expect(firstView.players.filter(function(player) {
            return player.id !== players[0].publicId;
        })).to.have.length(2).and.satisfy(function(opponents) {
            return opponents.every(function(player) {
                return player.faceUpCard && typeof player.faceUpCard === "object";
            });
        });
        expect(firstView.players.filter(function(player) {
            return player.id === players[0].publicId;
        })[0]).not.to.have.property("faceUpCard");
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.recordBid(players[2].playerId, 0);
        expect(engine.getClientState(players[0].playerId).self.hand).to.have.length(1);
    });

    it("queues safe activity events for game, round, trick, and scoring transitions", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1, 1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 2 }
            }
        });
        var players = ["first", "second"].map(function(name) {
            return engine.addPlayer(name + "-private-token", name);
        });
        engine.setReady(players[0].playerId, true);
        engine.setReady(players[1].playerId, true);
        var readinessEvents = engine.drainEvents();
        expect(readinessEvents.map(function(event) { return event.type; }))
            .to.deep.equal(["playerReady", "playerReady"]);
        expect(JSON.stringify(readinessEvents)).not.to.contain("private-token");

        engine.startGame();
        var startEvents = engine.drainEvents();
        expect(startEvents.map(function(event) { return event.type; }))
            .to.deep.equal(["gameStarted", "roundStarted"]);
        expect(startEvents[1].data.leader).to.be.a("string");

        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        expect(engine.drainEvents().map(function(event) { return event.type; }))
            .to.deep.equal(["biddingComplete"]);

        function playCurrentRound() {
            var leader = engine.getPlayerById(engine.state.currentTurn);
            var other = players.filter(function(player) {
                return player.playerId !== leader.playerId;
            })[0];
            var trumpColor = engine.state.trumpCard.color;
            leader.hand = [{
                id: "leader-" + engine.state.roundIndex,
                type: "number",
                color: trumpColor,
                number: 9
            }];
            other.hand = [{
                id: "other-" + engine.state.roundIndex,
                type: "number",
                color: trumpColor,
                number: 1
            }];
            engine.playCard(leader.playerId, leader.hand[0].id);
            engine.playCard(other.playerId, other.hand[0].id);
        }

        playCurrentRound();
        var firstRoundEvents = engine.drainEvents();
        expect(firstRoundEvents.map(function(event) { return event.type; }))
            .to.deep.equal(["trickComplete", "roundComplete", "roundStarted"]);
        expect(firstRoundEvents[0].data.winner).to.equal("first");
        expect(firstRoundEvents[1].data.roundIndex).to.equal(1);

        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.drainEvents();
        playCurrentRound();
        var finalEvents = engine.drainEvents();
        expect(finalEvents.map(function(event) { return event.type; }))
            .to.deep.equal(["trickComplete", "roundComplete", "gameEnded"]);
        expect(finalEvents[2].data.results).to.have.length(2);
        expect(JSON.stringify(finalEvents)).not.to.contain("private-token");
    });

    it("requires following suit and awards the led-suit trick", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second"]);
        var first = players[0];
        var second = players[1];
        first.hand = [{ id: "red-1", type: "number", color: "#ff0000", number: 1 }];
        second.hand = [
            { id: "blue-2", type: "number", color: "#0000ff", number: 2 },
            { id: "red-0", type: "number", color: "#ff0000", number: 0 }
        ];
        engine.state.trumpCard = {
            id: "trump", type: "number", color: "#0000ff", number: 0
        };
        engine.recordBid(first.playerId, 0);
        engine.recordBid(second.playerId, 1);
        engine.playCard(first.playerId, "red-1");

        expect(function() {
            engine.playCard(second.playerId, "blue-2");
        }).to.throw("must follow");
        engine.playCard(second.playerId, "red-0");
        expect(engine.state.lastTrickWinner).to.equal(first.playerId);
        expect(first.tricksWon).to.equal(1);
    });

    it("awards a trump-winning trick and the exact-bid bonus", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second"]);
        players[0].hand = [{ id: "red", type: "number", color: "#ff0000", number: 1 }];
        players[1].hand = [{ id: "blue", type: "number", color: "#0000ff", number: 2 }];
        engine.state.trumpCard = {
            id: "trump", type: "number", color: "#0000ff", number: 0
        };
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 1);
        engine.playCard(players[0].playerId, "red");
        engine.playCard(players[1].playerId, "blue");

        var winnerResult = engine.getClientState(players[0].playerId).lastResults.filter(function(result) {
            return result.playerId === players[1].publicId;
        })[0];
        expect(winnerResult.tricksWon).to.equal(1);
        expect(winnerResult.roundScore).to.equal(11);
        expect(winnerResult.score).to.equal(11);
    });

    it("scores action cards with the trick winner and retains a private-safe round result", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second", "third"]);
        players[0].hand = [{ id: "plus", type: "plus", color: "#000000", number: -1 }];
        players[1].hand = [{ id: "red", type: "number", color: "#ff0000", number: 1 }];
        players[2].hand = [{ id: "minus", type: "minus", color: "#000000", number: -1 }];
        engine.state.trumpCard = null;
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 1);
        engine.recordBid(players[2].playerId, 0);
        engine.playCard(players[0].playerId, "plus");
        engine.playCard(players[1].playerId, "red");
        engine.playCard(players[2].playerId, "minus");

        var results = engine.getClientState(players[0].playerId).lastResults;
        var winnerResult = results.filter(function(result) {
            return result.playerId === players[1].publicId;
        })[0];
        expect(winnerResult.tricksWon).to.equal(1);
        expect(winnerResult.roundScore).to.equal(11);
        expect(JSON.stringify(results)).not.to.contain(players[1].playerId);
    });

    it("completes consecutive rounds and returns final standings to the lobby", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1, 0],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 2 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second"]);
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 1);
        var leader = engine.getPlayerById(engine.state.currentTurn);
        var other = players.filter(function(player) {
            return player !== leader;
        })[0];
        leader.hand = [{ id: "lead", type: "number", color: "#ff0000", number: 1 }];
        other.hand = [{ id: "follow", type: "number", color: "#ff0000", number: 0 }];
        engine.playCard(leader.playerId, "lead");
        engine.playCard(other.playerId, "follow");
        expect(engine.state.phase).to.equal("bidding");
        expect(engine.state.round).to.equal(0);
        expect(engine.state.roundIndex).to.equal(1);

        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        leader = engine.getPlayerById(engine.state.currentTurn);
        other = players.filter(function(player) {
            return player !== leader;
        })[0];
        leader.hand = [{ id: "zero-lead", type: "number", color: "#ff0000", number: 1 }];
        other.hand = [{ id: "zero-follow", type: "number", color: "#ff0000", number: 0 }];
        engine.playCard(leader.playerId, "zero-lead");
        engine.playCard(other.playerId, "zero-follow");

        expect(engine.state.phase).to.equal("lobby");
        expect(engine.state.lastResults).to.have.length(2);
        expect(engine.state.lastResults[0]).to.have.property("score");
        expect(engine.state.lastResults[0]).to.have.property("roundScore");
    });

    it("updates the trump card for change cards and removes it for out cards", function() {
        var engine = createEngine();
        var players = addReadyPlayers(engine, ["first", "second"]);
        players[0].hand = [{ id: "change", type: "change", color: "#000000", number: -1 }];
        players[1].hand = [{ id: "out", type: "out", color: "#000000", number: -1 }];
        engine.state.deck = [{
            id: "replacement", type: "number", color: "#ff0000", number: 1
        }];
        engine.state.trumpCard = {
            id: "old-trump", type: "number", color: "#0000ff", number: 0
        };
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);
        engine.playCard(players[0].playerId, "change");
        expect(engine.state.trumpCard.id).to.equal("replacement");
        engine.playCard(players[1].playerId, "out");
        expect(engine.state.trumpCard).to.equal(null);
    });

    it("returns the trick winner for trump, lead suit, and no-number tricks", function() {
        var engine = createEngine();
        var first = engine.addPlayer("first", "First");
        var second = engine.addPlayer("second", "Second");
        engine.state.table = [
            { playerId: first.playerId, card: { type: "number", color: "#ff0000", number: 9 } },
            { playerId: second.playerId, card: { type: "number", color: "#0000ff", number: 1 } }
        ];
        engine.state.trumpCard = { color: "#0000ff" };
        expect(engine.getTrickWinner()).to.equal(second.playerId);
        engine.state.trumpCard = null;
        engine.state.leadColor = "#ff0000";
        expect(engine.getTrickWinner()).to.equal(first.playerId);
        engine.state.table = [
            { playerId: first.playerId, card: { type: "out" } },
            { playerId: second.playerId, card: { type: "plus" } }
        ];
        expect(engine.getTrickWinner()).to.equal(null);
    });

    it("ends an active game and leaves a lobby unchanged", function() {
        var engine = createEngine();
        var lobbyState = engine.endGame();
        expect(engine.state.phase).to.equal("lobby");
        expect(engine.endGame()).to.equal(lobbyState);
        var players = addReadyPlayers(engine, ["first", "second"]);
        engine.endGame();
        expect(engine.state.phase).to.equal("lobby");
        expect(engine.state.lastResults).to.have.length(2);
        expect(players[0].hand).to.deep.equal([]);
    });

    it("requires two removal votes for a disconnected player blocking the turn", function() {
        var now = 1000;
        var engine = createEngine({ now: function() { return now; } });
        var players = addReadyPlayers(engine, ["first", "second", "third"]);
        players.forEach(function(player) {
            engine.recordBid(player.playerId, 0);
        });
        var target = players[2];
        engine.disconnectPlayer(target.playerId);
        engine.state.currentTurn = target.playerId;
        now += 500;
        expect(engine.removalEligibility(players[0].playerId, target.playerId).eligible)
            .to.equal(true);
        engine.removePlayer(players[0].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.DISCONNECTED);
        engine.removePlayer(players[1].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.REMOVED);
    });

    it("allows lobby players to become spectators while keeping two players ready", function() {
        var engine = createEngine({
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 4 }
            }
        });
        var players = ["first", "second", "third", "fourth", "fifth"].map(function(name) {
            return engine.addPlayer(name, name);
        });
        engine.setReady(players[0].playerId, true);
        engine.setReady(players[1].playerId, true);
        engine.setReady(players[2].playerId, true);

        engine.makeSpectator(players[4].playerId, players[4].playerId);
        expect(players[4].role).to.equal(engineModule.playerRole.SPECTATOR);
        expect(function() {
            engine.makeSpectator(players[0].playerId, players[1].playerId);
        }).to.not.throw();
        expect(function() {
            engine.makeSpectator(players[0].playerId, players[2].playerId);
        }).to.throw("two players must remain ready");
        engine.makeSpectator(players[0].playerId, players[3].playerId);
        expect(players[3].role).to.equal(engineModule.playerRole.SPECTATOR);
        expect(players[4].role).to.equal(engineModule.playerRole.SPECTATOR);

        var twoReadyEngine = createEngine();
        var twoReady = ["one", "two", "three"].map(function(name) {
            return twoReadyEngine.addPlayer(name, name);
        });
        twoReadyEngine.setReady(twoReady[0].playerId, true);
        twoReadyEngine.setReady(twoReady[1].playerId, true);
        twoReadyEngine.makeSpectator(twoReady[0].playerId, twoReady[2].playerId);
        expect(twoReady[2].role).to.equal(engineModule.playerRole.SPECTATOR);
    });

    it("lets a spectator rejoin the lobby immediately without approval", function() {
        var engine = createEngine();
        var spectator = engine.addSpectator("rejoining-token", "Rejoining");

        engine.requestJoin(spectator.playerId);

        expect(spectator.role).to.equal(engineModule.playerRole.PLAYER);
        expect(spectator.joinRequested).to.equal(false);
        expect(spectator.joinApprovals).to.deep.equal([]);
        expect(engine.state.phase).to.equal("lobby");
    });

    it("removes disconnected lobby players without leaving the lobby or requiring a grace period", function() {
        var engine = createEngine({ gracePeriodMs: 60000 });
        var players = ["first", "second", "third"].map(function(name) {
            return engine.addPlayer(name, name);
        });
        engine.disconnectPlayer(players[0].playerId);

        engine.removePlayer(players[1].playerId, players[0].playerId);

        expect(engine.state.phase).to.equal("lobby");
        expect(engine.state.currentTurn).to.equal(null);
        expect(players[0].status).to.equal(engineModule.playerStatus.REMOVED);
        expect(players[1].hand).to.deep.equal([]);
        expect(players[2].hand).to.deep.equal([]);
    });

    it("requires two other connected players to remove a disconnected player who was ready", function() {
        var engine = createEngine({ gracePeriodMs: 60000 });
        var players = ["first", "second", "third", "fourth"].map(function(name) {
            return engine.addPlayer(name, name);
        });
        engine.setReady(players[0].playerId, true);
        engine.disconnectPlayer(players[0].playerId);
        expect(engine.getUserList(players[1].playerId)[0].wasReadyAtDisconnect)
            .to.equal(true);

        engine.removePlayer(players[1].playerId, players[0].playerId);
        expect(players[0].status).to.equal(engineModule.playerStatus.DISCONNECTED);
        expect(engine.getUserList(players[2].playerId)[0].removalApprovalCount).to.equal(1);
        engine.removePlayer(players[2].playerId, players[0].playerId);

        expect(players[0].status).to.equal(engineModule.playerStatus.REMOVED);
        expect(engine.state.phase).to.equal("lobby");
    });

    it("allows removal of a disconnected final bidder after the grace period", function() {
        var now = 1000;
        var engine = createEngine({ now: function() { return now; } });
        var players = addReadyPlayers(engine, ["first", "second", "third"]);
        engine.disconnectPlayer(players[2].playerId);
        now += 500;
        engine.recordBid(players[0].playerId, 0);
        engine.recordBid(players[1].playerId, 0);

        expect(engine.removalEligibility(players[0].playerId, players[2].playerId).eligible)
            .to.equal(true);
        engine.removePlayer(players[0].playerId, players[2].playerId);
        expect(players[2].status).to.equal(engineModule.playerStatus.DISCONNECTED);
        engine.removePlayer(players[1].playerId, players[2].playerId);
        expect(players[2].status).to.equal(engineModule.playerStatus.REMOVED);
        expect(engine.state.phase).to.equal("playing");
    });

    it("requires a simple majority to remove a disconnected player during a game", function() {
        var now = 1000;
        var engine = createEngine({
            now: function() { return now; },
            gracePeriodMs: 0,
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 4 }
            }
        });
        var players = addReadyPlayers(engine, ["one", "two", "three", "four", "five"]);
        var target = players[4];
        engine.state.phase = "playing";
        engine.state.currentTurn = target.playerId;
        engine.disconnectPlayer(target.playerId);
        now += 1;

        engine.removePlayer(players[0].playerId, target.playerId);
        engine.removePlayer(players[1].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.DISCONNECTED);
        expect(engine.getUserList(players[0].playerId).filter(function(player) {
            return player.id === target.publicId;
        })[0].removalApprovalRequired).to.equal(3);

        engine.removePlayer(players[2].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.REMOVED);
    });

    it("places mid-game joiners after the current turn sequence when removing a player", function() {
        var engine = createEngine({
            gracePeriodMs: 0,
            options: {
                cardsForRounds: [1, 1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 4 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second", "third", "fourth"]);
        var disconnected = players[1];
        engine.state.phase = "playing";
        engine.state.currentTurn = disconnected.playerId;
        engine.disconnectPlayer(disconnected.playerId);
        engine.removePlayer(players[0].playerId, disconnected.playerId);
        engine.removePlayer(players[2].playerId, disconnected.playerId);

        var joiner = engine.addSpectator("joiner-token", "Joiner");
        engine.requestJoin(joiner.playerId);
        engine.acceptJoinRequest(players[0].playerId, joiner.playerId);
        engine.acceptJoinRequest(players[2].playerId, joiner.playerId);
        engine.startRound();
        [players[0], players[2], players[3], joiner].forEach(function(player) {
            engine.recordBid(player.playerId, 0);
        });

        engine.state.currentTurn = players[3].playerId;
        engine.disconnectPlayer(players[3].playerId);
        engine.removePlayer(players[0].playerId, players[3].playerId);
        engine.removePlayer(players[2].playerId, players[3].playerId);

        expect(engine.state.currentTurn).to.equal(joiner.playerId);
        expect(joiner.seat).to.equal(2);
    });

    it("allows a strict majority to substitute a waiting spectator for a removed player", function() {
        var now = 1000;
        var engine = createEngine({
            now: function() { return now; },
            options: {
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000", "#0000ff"], numPerSuit: 3 }
            }
        });
        var players = addReadyPlayers(engine, ["first", "second", "third", "fourth"]);
        var spectator = engine.addPlayer("spectator-private-credential", "Spectator");
        var target = engine.getPlayerById(engine.state.currentTurn);
        target.score = 7;
        engine.disconnectPlayer(target.playerId);
        now += 500;
        players.filter(function(player) {
            return player !== target;
        }).forEach(function(player) {
            engine.recordBid(player.playerId, 0);
        });
        engine.removePlayer(players[1].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.DISCONNECTED);
        engine.removePlayer(players[2].playerId, target.playerId);
        expect(target.status).to.equal(engineModule.playerStatus.REMOVED);

        expect(function() {
            engine.substituteSpectator(
                spectator.playerId,
                target.playerId,
                [players[1].playerId]
            );
        }).to.throw("majority");
        var substitute = engine.substituteSpectator(
            spectator.playerId,
            target.playerId,
            [players[1].playerId, players[2].playerId]
        );

        expect(substitute.role).to.equal(engineModule.playerRole.PLAYER);
        expect(substitute.score).to.equal(7);
        expect(engine.getPlayers()).not.to.include(target);
    });

    it("rejects option changes that would leave more lobby players than the new cap", function() {
        var engine = createEngine();
        engine.addPlayer("one", "One");
        engine.addPlayer("two", "Two");
        engine.addPlayer("three", "Three");
        expect(function() {
            engine.updateOptions({
                cardsForRounds: [1],
                cardOptions: { colors: ["#ff0000"], numPerSuit: 3 }
            });
        }).to.throw("more players in the lobby than the player limit");
    });
});
