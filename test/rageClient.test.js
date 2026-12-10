var expect = require("chai").expect;
var fs = require("fs");
var path = require("path");
var JSDOM = require("jsdom").JSDOM;

var html = fs.readFileSync(path.join(__dirname, "../htmlRage/index.html"), "utf8");
var styles = fs.readFileSync(path.join(__dirname, "../htmlRage/css/styles.css"), "utf8");
var clientPath = path.join(__dirname, "../htmlRage/js/rageClient.js");
var currentBrowser;

function createBrowser(width, height, url) {
    var canvasWidth = width || 800;
    var canvasHeight = height || 500;
    var dom = new JSDOM(html, {
        runScripts: "outside-only",
        url: url || "http://localhost/"
    });
    var emitted = [];
    var listeners = {};
    var drawing = [];
    var drawingColors = [];
    var rectangles = [];
    var ioAddress;
    var socket = {
        on: function(event, listener) {
            listeners[event] = listener;
        },
        emit: function(event, payload, callback) {
            emitted.push({ event: event, payload: payload, callback: callback });
        },
        trigger: function(event, payload) {
            if (listeners[event]) {
                listeners[event](payload);
            }
        }
    };
    dom.window.HTMLCanvasElement.prototype.getContext = function() {
        return {
            fillRect: function(x, y, width, height) {
                rectangles.push({
                    x: x,
                    y: y,
                    width: width,
                    height: height,
                    color: this.fillStyle
                });
            },
            strokeRect: function() {},
            fillText: function(text) {
                drawing.push(String(text));
                drawingColors.push({ text: String(text), color: this.fillStyle });
            },
            strokeText: function(text) { drawing.push(String(text)); },
            measureText: function(text) {
                var match = this.font.match(/([\d.]+)px/);
                var fontSize = match ? Number(match[1]) : 16;
                return { width: String(text).length * fontSize * 0.6 };
            },
            save: function() {},
            restore: function() {},
            translate: function() {},
            rotate: function() {}
        };
    };
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "clientWidth", {
        configurable: true,
        get: function() { return canvasWidth; }
    });
    Object.defineProperty(dom.window, "innerWidth", {
        configurable: true,
        get: function() { return canvasWidth / 0.8; }
    });
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "clientHeight", {
        configurable: true,
        get: function() { return canvasHeight; }
    });
    dom.window.HTMLCanvasElement.prototype.getBoundingClientRect = function() {
        return { width: canvasWidth, height: canvasHeight, left: 0, top: 0 };
    };
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.io = function(address) {
        ioAddress = address;
        return socket;
    };
    delete require.cache[require.resolve(clientPath)];
    require(clientPath);
    currentBrowser = dom;
    return {
        dom: dom,
        socket: socket,
        ioAddress: ioAddress,
        emitted: emitted,
        drawing: drawing,
        drawingColors: drawingColors,
        rectangles: rectangles
    };
}

function lastEmitted(browser, event) {
    return browser.emitted.filter(function(item) {
        return item.event === event;
    }).slice(-1)[0];
}

describe("RAGE browser client", function() {
    afterEach(function() {
        if (currentBrowser) {
            currentBrowser.window.close();
            currentBrowser = null;
        }
        delete require.cache[require.resolve(clientPath)];
        delete global.window;
        delete global.document;
        delete global.localStorage;
        delete global.io;
    });

    it("rejoins with its stored token and renders untrusted names and chat as text", function() {
        var browser = createBrowser();
        browser.dom.window.localStorage.setItem("rageReconnectToken", "stable-token");
        browser.socket.trigger("connect");
        expect(lastEmitted(browser, "join").payload.token).to.equal("stable-token");

        browser.socket.trigger("joined", {
            token: "stable-token",
            playerId: "public-id",
            userName: "Player"
        });
        browser.socket.trigger("gameState", {
            phase: "lobby",
            round: 0,
            roundSize: 0,
            players: [{
                id: "public-id",
                userName: "<img src=x onerror=alert(1)>",
                role: "player",
                status: "connected",
                score: 0,
                ready: false,
                color: "#ffffff"
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                hand: []
            },
            table: [],
            trumpCard: null
        });
        browser.socket.trigger("message", {
            data: "<script>alert(1)</script>",
            color: "#ffffff"
        });

        expect(browser.dom.window.document.querySelector("#userlist img")).to.equal(null);
        expect(browser.dom.window.document.querySelector("#userlist").textContent)
            .to.contain("<img src=x onerror=alert(1)>");
        expect(browser.dom.window.document.querySelector("#chatlog script")).to.equal(null);
        expect(browser.dom.window.document.querySelector("#chatlog").textContent)
            .to.equal("<script>alert(1)</script>");
    });

    it("uses the lobby handshake and bridges acknowledged game commands", function() {
        var browser = createBrowser(800, 500,
            "http://localhost/RageConnect/?ID=RageConnect3");
        expect(browser.ioAddress).to.equal(browser.dom.window.location.href);

        browser.socket.trigger("connect");
        var handshake = lastEmitted(browser, "sendUsername");
        expect(handshake.payload.name).to.equal("Player");
        expect(lastEmitted(browser, "gameCommands")).to.equal(undefined);
        handshake.callback("lobby-player-id");
        expect(browser.dom.window.localStorage.commsID).to.equal("lobby-player-id");

        var joinRequest = lastEmitted(browser, "gameCommands");
        expect(joinRequest.payload.command).to.equal("join");
        expect(joinRequest.payload.data.userName).to.equal("Player");

        browser.socket.trigger("gameCommands", {
            command: "gameState",
            data: {
                phase: "bidding",
                round: 0,
                roundSize: 1,
                currentTurn: "public-id",
                leader: "public-id",
                players: [],
                table: [],
                trumpCard: null,
                self: {
                    playerId: "public-id",
                    userName: "Player",
                    role: "player",
                    ready: false,
                    bidSubmitted: false,
                    hand: []
                }
            }
        });
        browser.dom.window.document.querySelector("#bidArray button").click();
        var bidRequest = lastEmitted(browser, "gameCommands");
        expect(bidRequest.payload.command).to.equal("bid");
        expect(bidRequest.payload.data).to.equal(0);
        bidRequest.callback({ ok: false, error: "Not your turn." });
        expect(browser.dom.window.document.getElementById("activityLog").textContent)
            .to.contain("Not your turn.");
    });

    it("keeps activity separate from chat and deduplicates private error alerts", function() {
        var browser = createBrowser();
        var document = browser.dom.window.document;
        var usersPanel = document.getElementById("users");
        var sidebarTabs = document.getElementById("sidebarTabs");
        var activityPanel = document.getElementById("activityPanel");
        var chatPanel = document.getElementById("chatPanel");

        expect(usersPanel.compareDocumentPosition(sidebarTabs) &
            browser.dom.window.Node.DOCUMENT_POSITION_FOLLOWING).to.not.equal(0);
        expect(sidebarTabs.compareDocumentPosition(activityPanel) &
            browser.dom.window.Node.DOCUMENT_POSITION_FOLLOWING).to.not.equal(0);

        browser.socket.trigger("message", {
            data: "Other: unread message",
            isOwnMessage: false
        });
        browser.socket.trigger("message", {
            data: "You: my own message",
            isOwnMessage: true
        });
        expect(document.getElementById("chatBadge").textContent).to.equal("1");
        document.getElementById("chatTab").click();
        expect(document.getElementById("chatBadge").textContent).to.equal("");
        browser.socket.trigger("message", { data: "Hello from chat", color: "#ffffff" });
        expect(document.getElementById("chatBadge").textContent).to.equal("");
        var activity = {
            id: "activity-error-1",
            type: "error",
            title: "<img src=x onerror=alert(1)>",
            message: "It is not your turn.",
            scope: "you"
        };
        browser.socket.trigger("activity", activity);
        browser.socket.trigger("serverError", {
            id: activity.id,
            error: activity.message
        });
        document.getElementById("rulesButton").click();
        lastEmitted(browser, "getRules").callback({
            ok: false,
            id: activity.id,
            error: activity.message
        });

        expect(chatPanel.style.display).to.equal("block");
        expect(activityPanel.style.display).to.equal("none");
        expect(document.getElementById("chatlog").textContent).to.contain("Hello from chat");
        expect(document.getElementById("activityLog").textContent).to.contain(activity.message);
        expect(document.querySelector("#activityLog img")).to.equal(null);
        expect(document.querySelector(".activity-entry-heading").textContent)
            .to.equal(activity.title);
        expect(document.querySelectorAll("[data-activity-id='" + activity.id + "']"))
            .to.have.length(1);
        expect(document.getElementById("activityAlert").style.display).to.equal("flex");
        expect(document.getElementById("activityAlertMessage").textContent)
            .to.equal(activity.message);
        expect(document.getElementById("activityBadge").textContent).to.equal("1");

        document.getElementById("dismissActivityAlert").click();
        expect(document.getElementById("activityAlert").style.display).to.equal("none");
        expect(document.getElementById("activityLog").textContent).to.contain(activity.message);
        document.getElementById("activityTab").click();
        expect(activityPanel.style.display).to.equal("flex");
        expect(document.getElementById("activityBadge").textContent).to.equal("");
        browser.socket.trigger("message", {
            data: "Other: another unread message",
            isOwnMessage: false
        });
        expect(document.getElementById("chatBadge").textContent).to.equal("1");
        document.getElementById("chatTab").click();
        expect(document.getElementById("chatBadge").textContent).to.equal("");
    });

    it("renders legal bid controls and emits a selected bid", function() {
        var browser = createBrowser();
        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 3,
            roundSize: 3,
            currentTurn: "public-id",
            leader: "public-id",
            players: [],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                bidSubmitted: false,
                hand: []
            }
        });
        var buttons = browser.dom.window.document.querySelectorAll("#bidArray button");
        expect(buttons.length).to.equal(4);
        browser.socket.trigger("activity", {
            id: "before-bid",
            type: "error",
            title: "Action error",
            message: "You need to bid first.",
            scope: "you"
        });
        buttons[2].click();
        expect(lastEmitted(browser, "bid").payload).to.equal(2);
        lastEmitted(browser, "bid").callback({ ok: true });
        expect(browser.dom.window.document.getElementById("activityAlert").style.display)
            .to.equal("none");
        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 3,
            roundSize: 3,
            currentTurn: "public-id",
            leader: "public-id",
            players: [],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                bid: 2,
                bidSubmitted: true,
                hand: []
            }
        });
        buttons = browser.dom.window.document.querySelectorAll("#bidArray button");
        expect(buttons[2].getAttribute("aria-pressed")).to.equal("true");
        buttons[3].click();
        expect(lastEmitted(browser, "bid").payload).to.equal(3);
        expect(browser.dom.window.document.getElementById("bidHelp").textContent)
            .to.contain("revised until");
    });

    it("recreates the bid layout with a table, trump, hidden opponents and the player's hand", function() {
        var browser = createBrowser();
        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 10,
            roundSize: 10,
            currentTurn: "public-id",
            leader: "public-id",
            trumpCard: {
                id: "trump",
                type: "number",
                color: "#0000ff",
                number: 10
            },
            table: [],
            players: [{
                id: "opponent-id",
                userName: "Opponent",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: null,
                cardsLeft: 10,
                color: "#ffffff"
            }, {
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected",
                score: 2,
                tricksWon: 0,
                bid: null,
                cardsLeft: 10,
                color: "#ffffff"
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                bidSubmitted: false,
                hand: Array.from({ length: 10 }, function(_, index) {
                    return {
                        id: "hand-" + index,
                        type: index === 0 ? "minus" : "number",
                        color: index === 0 ? "#000000" : "#ff0000",
                        number: index
                    };
                })
            }
        });

        expect(browser.dom.window.document.getElementById("bidTitle").textContent)
            .to.equal("Select Your Bid");
        expect(browser.dom.window.document.querySelectorAll("#bidArray button")).to.have.length(11);
        expect(browser.dom.window.document.getElementById("title").style.display).to.equal("none");
        expect(browser.dom.window.document.getElementById("lobbyControls").style.display)
            .to.equal("none");
        expect(browser.drawing).to.include("10");
        expect(browser.drawing).to.include("Opponent");
        expect(browser.drawing).to.include("Player");
        expect(browser.drawing).to.include("score");
        expect(browser.drawing).to.include("0");
        expect(browser.drawing).to.include("█");
        expect(browser.drawing).to.include("MINUS");
        expect(browser.rectangles.length).to.be.greaterThan(12);
    });

    it("renders a played card at its seat and formats play-phase user scores safely", function() {
        var browser = createBrowser();
        browser.socket.trigger("joined", {
            token: "private-token",
            playerId: "self-id",
            userName: "Cerspen"
        });
        browser.socket.trigger("gameState", {
            phase: "playing",
            round: 1,
            roundSize: 1,
            currentTurn: "self-id",
            leader: "opponent-id",
            trumpCard: {
                id: "trump",
                type: "number",
                color: "#0000ff",
                number: 10
            },
            table: [{
                playerId: "opponent-id",
                card: {
                    id: "played",
                    type: "number",
                    color: "#0000ff",
                    number: 14
                }
            }],
            players: [{
                id: "opponent-id",
                userName: "sphonecer",
                role: "player",
                status: "connected",
                score: -5,
                tricksWon: 0,
                bid: 6,
                cardsLeft: 9,
                color: "#ffffff"
            }, {
                id: "self-id",
                userName: "Cerspen",
                role: "player",
                status: "connected",
                score: -5,
                tricksWon: 0,
                bid: 5,
                cardsLeft: 10,
                color: "#ffffff"
            }],
            self: {
                playerId: "self-id",
                userName: "Cerspen",
                role: "player",
                ready: false,
                bidSubmitted: true,
                hand: [{
                    id: "hand-card",
                    type: "minus",
                    color: "#000000",
                    number: -1
                }]
            }
        });

        var users = browser.dom.window.document.getElementById("userlist").textContent;
        expect(users).to.contain("0/6...sphonecer : -5");
        expect(users).to.contain("0/5...Cerspen : -5");
        expect(browser.drawing).to.include("14");
        expect(browser.drawing).to.include("10");
        expect(browser.drawing).to.include("score");
        expect(browser.drawing).to.include("-5");
        expect(browser.drawing).to.include("6");
        expect(browser.drawing).to.include("5");
        expect(browser.drawing).to.include("none");
    });

    it("expands the table background to cover names with more than five players", function() {
        var browser = createBrowser(800, 500);
        var players = Array.from({ length: 6 }, function(_, index) {
            return {
                id: "player-" + index,
                userName: "Player " + index,
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: 1,
                color: "#ffffff"
            };
        });
        browser.socket.trigger("gameState", {
            phase: "playing",
            round: 1,
            roundSize: 1,
            currentTurn: "player-0",
            players: players,
            table: [],
            trumpCard: null,
            self: {
                playerId: "player-0",
                userName: "Player 0",
                role: "player",
                hand: Array.from({ length: 10 }, function(_, index) {
                    return {
                        id: "hand-" + index,
                        type: "number",
                        color: "#ff0000",
                        number: index
                    };
                })
            }
        });

        var table = browser.rectangles.filter(function(rectangle) {
            return rectangle.color === "#777777";
        })[0];
        expect(table.width).to.be.greaterThan(800 * 0.37);
        expect(table.x).to.be.at.least(0);
        expect(table.y).to.be.at.least(0);
        expect(table.y + table.height).to.be.at.most(500);
    });

    it("shows every opponent's card during zero-card bidding without showing the player's own", function() {
        var browser = createBrowser(560, 500);
        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 0,
            roundSize: 1,
            zeroRound: true,
            currentTurn: "public-id",
            players: [{
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: null,
                color: "#ffffff"
            }, {
                id: "opponent-one",
                userName: "Opponent One",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: null,
                color: "#ffffff",
                faceUpCard: { id: "red-card", type: "number", color: "#ff0000", number: 4 }
            }, {
                id: "opponent-two",
                userName: "Opponent Two",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: null,
                color: "#ffffff",
                faceUpCard: { id: "blue-card", type: "number", color: "#0000ff", number: 7 }
            }],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                bidSubmitted: false,
                hand: []
            }
        });

        var cardColors = browser.rectangles.map(function(rectangle) {
            return rectangle.color;
        });
        expect(cardColors).to.include("#ff0000").and.include("#0000ff");
        expect(browser.drawing).to.include("4").and.include("7");
        expect(browser.dom.window.document.getElementById("mobileHand").textContent)
            .to.contain("Your card is hidden until bidding ends.");
    });

    it("keeps the bidding hand visible inside the mobile viewport", function() {
        var width = 312;
        var canvasHeight = 844;
        var visibleHeight = 640;
        var browser = createBrowser(width, canvasHeight);
        Object.defineProperty(browser.dom.window, "innerHeight", {
            configurable: true,
            value: visibleHeight
        });
        var bidState = {
            phase: "bidding",
            round: 1,
            roundSize: 10,
            currentTurn: "public-id",
            zeroRound: false,
            players: [{
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: 1,
                color: "#ffffff"
            }],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                bidSubmitted: false,
                hand: Array.from({ length: 10 }, function(_, index) {
                    return {
                        id: "hand-" + index,
                        type: "number",
                        color: "#ff0000",
                        number: index
                    };
                })
            }
        };
        browser.socket.trigger("gameState", bidState);

        var mobileHand = browser.dom.window.document.getElementById("mobileHand");
        var handCards = mobileHand.querySelectorAll(".mobileHandCard");
        expect(mobileHand.style.display).to.equal("flex");
        expect(handCards).to.have.length(10);
        expect(handCards[0].style.backgroundColor).to.equal("rgb(255, 0, 0)");
        expect(handCards[0].disabled).to.equal(false);
        handCards[0].click();
        expect(document.getElementById("activityAlertMessage").textContent)
            .to.equal("You need to bid first.");
        expect(browser.emitted.filter(function(item) { return item.event === "playCard"; }))
            .to.have.length(0);
        expect(styles).to.match(/bottom:\s*max\(12px, env\(safe-area-inset-bottom, 0px\)\)/);
        expect(html).to.match(/<meta name="viewport" content="width=device-width, initial-scale=1">/);
        expect(styles).to.match(/height:\s*100dvh/);

        var playState = Object.assign({}, bidState, {
            phase: "playing",
            currentTurn: "public-id",
            self: Object.assign({}, bidState.self, { bidSubmitted: true })
        });
        browser.socket.trigger("gameState", playState);
        var playableCard = mobileHand.querySelector(".mobileHandCard");
        expect(playableCard.disabled).to.equal(false);
        playableCard.click();
        lastEmitted(browser, "playCard").callback({ ok: true });
        expect(document.getElementById("activityAlert").style.display).to.equal("none");
        expect(lastEmitted(browser, "playCard").payload).to.equal("hand-0");
    });

    it("confirms a manual game end and hides the control in the lobby", function() {
        var browser = createBrowser();
        var endGameButton = browser.dom.window.document.getElementById("endGameButton");
        browser.socket.trigger("gameState", {
            phase: "lobby",
            players: [],
            self: { playerId: "public-id", role: "player", userName: "Player", hand: [] },
            table: [],
            trumpCard: null
        });
        expect(endGameButton.style.display).to.equal("none");

        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 1,
            roundSize: 1,
            currentTurn: "public-id",
            leader: "public-id",
            players: [],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                role: "player",
                userName: "Player",
                bidSubmitted: false,
                hand: []
            }
        });
        expect(endGameButton.style.display).to.equal("none");
        browser.dom.window.confirm = function() { return false; };
        endGameButton.click();
        expect(lastEmitted(browser, "endGame")).to.equal(undefined);

        browser.socket.trigger("endGamePrompt");
        expect(endGameButton.style.display).to.equal("inline-block");
        browser.dom.window.confirm = function() { return true; };
        endGameButton.click();
        expect(lastEmitted(browser, "endGame").payload).to.equal(null);

        browser.socket.trigger("gameState", {
            phase: "lobby",
            players: [],
            self: { playerId: "public-id", role: "player", userName: "Player", hand: [] },
            table: [],
            trumpCard: null
        });
        expect(endGameButton.style.display).to.equal("none");
    });

    it("hides the RAGE title outside the lobby and offers removal for disconnected players", function() {
        var browser = createBrowser();
        browser.socket.trigger("gameState", {
            phase: "lobby",
            round: 0,
            players: [{
                id: "disconnected-id",
                userName: "Disconnected",
                role: "player",
                status: "disconnected",
                score: 0,
                ready: false,
                color: "#ffffff"
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                hand: []
            },
            table: [],
            trumpCard: null
        });
        var title = browser.dom.window.document.getElementById("title");
        expect(title.style.display).to.equal("flex");
        var removeButton = browser.dom.window.document.querySelector("#userlist button");
        expect(removeButton.textContent).to.equal("Remove");
        removeButton.click();
        expect(lastEmitted(browser, "removePlayer").payload).to.equal("disconnected-id");

        browser.socket.trigger("gameState", {
            phase: "playing",
            round: 1,
            players: [],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                hand: []
            },
            table: [],
            trumpCard: null
        });
        expect(title.style.display).to.equal("none");
    });

    it("shows bidding progress and lobby spectator controls", function() {
        var browser = createBrowser();
        var document = browser.dom.window.document;
        browser.socket.trigger("gameState", {
            phase: "bidding",
            roundSize: 1,
            players: [{
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected",
                bidSubmitted: true,
                bid: 0,
                score: 0
            }, {
                id: "other-id",
                userName: "Other",
                role: "player",
                status: "connected",
                bidSubmitted: false,
                bid: null,
                score: 0
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                hand: []
            },
            table: [],
            trumpCard: null
        });
        expect(document.getElementById("userlist").textContent)
            .to.contain("finished bidding");
        expect(document.getElementById("userlist").textContent)
            .to.contain("still needs to bid");
        expect(document.getElementById("bidHelp").textContent)
            .not.to.contain(" of ");
        expect(document.getElementById("userlist").children[0].style.color)
            .to.equal("rgb(0, 128, 0)");
        expect(document.getElementById("userlist").children[1].style.color)
            .to.equal("rgb(204, 0, 0)");
        expect(browser.drawingColors.filter(function(item) {
            return item.text === "Player";
        }).slice(-1)[0].color).to.equal("#008000");
        expect(browser.drawingColors.filter(function(item) {
            return item.text === "Other";
        }).slice(-1)[0].color).to.equal("#cc0000");

        browser.socket.trigger("gameState", {
            phase: "lobby",
            players: [{
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected",
                ready: true
            }, {
                id: "ready-two",
                userName: "Ready Two",
                role: "player",
                status: "connected",
                ready: true
            }, {
                id: "ready-three",
                userName: "Ready Three",
                role: "player",
                status: "connected",
                ready: false
            }, {
                id: "not-ready",
                userName: "Not Ready",
                role: "player",
                status: "connected",
                ready: false
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: true,
                hand: []
            },
            table: [],
            trumpCard: null
        });
        var targetLine = Array.from(document.querySelectorAll("#userlist > div"))
            .filter(function(line) { return line.textContent.indexOf("Not Ready") >= 0; })[0];
        var makeSpectator = targetLine.querySelector("button");
        expect(makeSpectator).to.not.equal(undefined);
        makeSpectator.click();
        expect(lastEmitted(browser, "makeSpectator").payload).to.equal("not-ready");
        document.getElementById("makeSpectatorButton").click();
        expect(lastEmitted(browser, "makeSpectator").payload).to.equal(null);
    });

    it("lets a spectator change their name during an active game", function() {
        var browser = createBrowser();
        var document = browser.dom.window.document;
        browser.socket.trigger("gameState", {
            phase: "playing",
            players: [{
                id: "spectator-id",
                userName: "Spectator",
                role: "spectator",
                status: "connected"
            }],
            self: {
                playerId: "spectator-id",
                userName: "Spectator",
                role: "spectator",
                hand: []
            },
            table: [],
            trumpCard: null
        });
        var controls = document.getElementById("spectatorNameControls");
        expect(controls.style.display).to.equal("flex");
        document.getElementById("spectatorUserName").value = "New name";
        document.getElementById("spectatorNameButton").click();
        expect(lastEmitted(browser, "userName").payload).to.equal("New name");
    });

    it("shows a visible swatch for each wild color before selection", function() {
        var browser = createBrowser(400, 700);
        var document = browser.dom.window.document;
        browser.socket.trigger("gameState", {
            phase: "bidding",
            roundSize: 1,
            dealColors: ["#ff0000", "#0000ff"],
            players: [{
                id: "public-id",
                userName: "Player",
                role: "player",
                status: "connected"
            }],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                hand: [{ id: "wild-card", type: "wild", configured: false }]
            },
            table: [],
            trumpCard: null
        });
        document.querySelector(".mobileWildEdit").click();

        var choices = document.querySelectorAll(".wild-color-choice");
        expect(choices).to.have.length(2);
        expect(choices[0].textContent).to.equal("Color 1");
        expect(choices[0].querySelector(".wild-color-swatch").style.backgroundColor)
            .to.equal("rgb(255, 0, 0)");
        expect(choices[1].querySelector(".wild-color-swatch").style.backgroundColor)
            .to.equal("rgb(0, 0, 255)");
        choices[1].click();
        expect(document.getElementById("wildColor").value).to.equal("#0000ff");
        expect(choices[1].getAttribute("aria-pressed")).to.equal("true");
    });

    it("sends the configured rounds and deck options through the options event", function() {
        var browser = createBrowser();
        browser.dom.window.document.getElementById("optionsButton").click();
        browser.socket.trigger("rules", {
            minPlayers: 2,
            maxPlayers: 8,
            options: {
                cardsForRounds: [2, 1, 0],
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 4
                }
            }
        });
        expect(browser.dom.window.document.getElementById("optionsEditor").style.display)
            .to.equal("block");
        browser.dom.window.document.getElementById("numPerSuit").value = "6";
        browser.dom.window.document.querySelector("#numCardTable tbody input[type=number]").value = "3";
        browser.dom.window.document.getElementById("submitOptions").click();

        var options = lastEmitted(browser, "options").payload;
        expect(options.cardsForRounds).to.deep.equal([3, 1, 0]);
        expect(options.cardOptions.numPerSuit).to.equal(6);
        expect(options.cardOptions.colors).to.deep.equal(["#ff0000", "#0000ff"]);
        expect(options.useTrump).to.equal(true);
        expect(options.wildCount).to.equal(2);
        lastEmitted(browser, "options").callback({
            ok: false,
            error: "current and completed round sizes cannot be changed during a game"
        });
        expect(browser.dom.window.document.getElementById("optionsEditor").style.display)
            .to.equal("block");
        expect(browser.dom.window.document.getElementById("activityAlertMessage").textContent)
            .to.contain("current and completed round sizes");
        expect(styles).to.match(/\.modal\s*\{[^}]*z-index:\s*20/);
    });

    it("opens options directly from the Rules pane", function() {
        var browser = createBrowser();
        browser.dom.window.document.getElementById("rulesButton").click();
        browser.socket.trigger("rules", {
            minPlayers: 2,
            maxPlayers: 8,
            roundIndex: -1,
            options: {
                cardsForRounds: [2, 1],
                useTrump: true,
                wildCount: 2,
                cardOptions: {
                    colors: ["#ff0000", "#0000ff"],
                    numPerSuit: 4
                }
            }
        });
        expect(browser.dom.window.document.getElementById("myModal").style.display)
            .to.equal("block");
        browser.dom.window.document.getElementById("changeRule").click();
        expect(browser.dom.window.document.getElementById("optionsEditor").style.display)
            .to.equal("block");
        expect(browser.dom.window.document.getElementById("myModal").style.display)
            .to.equal("none");
    });

    it("requires player approval for a spectator rejoining during a game", function() {
        var browser = createBrowser();
        var document = browser.dom.window.document;
        browser.socket.trigger("gameState", {
            phase: "bidding",
            round: 1,
            roundSize: 1,
            currentTurn: "player-id",
            players: [{
                id: "player-id",
                userName: "Player",
                role: "player",
                status: "connected",
                score: 0,
                tricksWon: 0,
                bid: null,
                color: "#ffffff"
            }, {
                id: "spectator-id",
                userName: "Spectator",
                role: "spectator",
                status: "connected",
                score: 0,
                tricksWon: 0,
                joinRequested: true,
                joinApproved: false,
                joinApprovalCount: 0,
                joinApprovalRequired: 2,
                joinAcceptedByViewer: false,
                color: "#444444"
            }],
            table: [],
            self: {
                playerId: "player-id",
                userName: "Player",
                role: "player",
                hand: []
            }
        });
        var approveButton = Array.from(document.querySelectorAll(".joinRequestButton"))
            .filter(function(button) { return button.tagName === "BUTTON"; })[0];
        expect(approveButton.textContent).to.contain("Approve rejoin");
        approveButton.click();
        expect(lastEmitted(browser, "acceptJoin").payload).to.equal("spectator-id");
        expect(document.getElementById("userlist").textContent)
            .to.contain("Approve rejoin");

        browser.socket.trigger("gameState", {
            phase: "lobby",
            players: [{
                id: "spectator-id",
                userName: "Spectator",
                role: "spectator",
                status: "connected",
                joinRequested: false,
                color: "#444444"
            }],
            table: [],
            self: {
                playerId: "spectator-id",
                userName: "Spectator",
                role: "spectator",
                hand: []
            }
        });
        var requestButton = Array.from(document.querySelectorAll(".joinRequestButton"))
            .filter(function(button) { return button.tagName === "BUTTON"; })[0];
        expect(requestButton.textContent).to.equal("Rejoin as player");
        requestButton.click();
        expect(lastEmitted(browser, "requestJoin").payload).to.equal(null);
    });

    it("previews descending ranks by color and locks current and completed rounds", function() {
        var browser = createBrowser();
        var document = browser.dom.window.document;
        browser.socket.trigger("gameState", {
            phase: "bidding",
            roundIndex: 1,
            round: 1,
            roundSize: 1,
            players: [],
            table: [],
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                hand: []
            }
        });
        browser.drawing.length = 0;
        browser.socket.trigger("rules", {
            minPlayers: 2,
            maxPlayers: 4,
            nextMaxPlayers: 6,
            roundIndex: 1,
            options: {
                cardsForRounds: [2, 1, 0],
                useTrump: true,
                wildCount: 2,
                cardOptions: {
                    colors: ["#ff0000", "#00ff00", "#0000ff"],
                    numPerSuit: 2
                }
            }
        });

        expect(browser.drawing).to.deep.equal(["1", "1", "0", "0", "1", "1"]);
        document.getElementById("changeRule").click();
        var roundRows = document.querySelectorAll("#numCardTable tbody tr");
        expect(roundRows[0].querySelector("input[type=number]").disabled).to.equal(true);
        expect(roundRows[1].querySelector("input[type=number]").disabled).to.equal(true);
        expect(roundRows[2].querySelector("input[type=number]").disabled).to.equal(false);
        expect(document.getElementById("optionsTiming").textContent)
            .to.contain("Current and completed rounds are locked");
        expect(document.getElementById("trumpRules").textContent)
            .to.contain("next deal");
    });

    it("submits a card clicked from the rendered hand when it is the player's turn", function() {
        var browser = createBrowser();
        browser.socket.trigger("gameState", {
            phase: "playing",
            round: 1,
            roundSize: 1,
            currentTurn: "public-id",
            leader: "public-id",
            players: [],
            table: [],
            trumpCard: null,
            self: {
                playerId: "public-id",
                userName: "Player",
                role: "player",
                ready: false,
                hand: [{ id: "card-1", type: "number", color: "#ff0000", number: 1 }]
            }
        });
        var canvas = browser.dom.window.document.getElementById("gameBoard");
        canvas.dispatchEvent(new browser.dom.window.MouseEvent("click", {
            bubbles: true,
            clientX: 440,
            clientY: 450
        }));
        expect(lastEmitted(browser, "playCard").payload).to.equal("card-1");
    });
});
