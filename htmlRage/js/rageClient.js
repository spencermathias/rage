"use strict";

(function() {
    function createLobbySocket() {
        var transport = io(window.location.href);
        var listeners = Object.create(null);

        function dispatch(event, data) {
            (listeners[event] || []).slice().forEach(function(listener) {
                listener(data);
            });
        }

        transport.on("connect", function() {
            transport.emit("sendUsername", {
                ID: localStorage.commsID,
                name: localStorage.rageUserName || "Player",
                data: localStorage.rageUserName || "Player"
            }, function(response) {
                if (response === "return") {
                    window.location.href = "/";
                    return;
                }
                localStorage.commsID = response;
                dispatch("connect");
            });
        });
        transport.on("gameCommands", function(message) {
            dispatch(message.command, message.data);
        });
        transport.on("message", function(message) {
            dispatch("message", message);
        });
        transport.on("disconnect", function(reason) {
            dispatch("disconnect", reason);
        });

        return {
            on: function(event, listener) {
                if (!listeners[event]) {
                    listeners[event] = [];
                }
                listeners[event].push(listener);
                return this;
            },
            emit: function(event, payload, callback) {
                if (typeof payload === "function") {
                    callback = payload;
                    payload = undefined;
                }
                transport.emit("gameCommands", {
                    command: event,
                    data: payload
                }, callback);
                return this;
            }
        };
    }

    var socket = window.location.pathname === "/" ? io() : createLobbySocket();
    var state = null;
    var rules = null;
    var editingOptions = false;
    var endGamePrompted = false;
    var publicId = null;
    var cardBounds = [];
    var activityIds = Object.create(null);
    var recentActivityIds = [];
    var activityCounter = 0;
    var activityUnread = 0;
    var chatUnread = 0;
    var canvas = document.getElementById("gameBoard");
    var context = canvas.getContext("2d");
    var subtitle = document.getElementById("subtitle");
    var titleBar = document.getElementById("title");
    var lobbyControls = document.getElementById("lobbyControls");
    var userNameInput = document.getElementById("userName");
    var readyButton = document.getElementById("readyButton");
    var makeSpectatorButton = document.getElementById("makeSpectatorButton");
    var spectatorNameControls = document.getElementById("spectatorNameControls");
    var spectatorUserName = document.getElementById("spectatorUserName");
    var bidOverlay = document.getElementById("bidOverlay");
    var mobileHand = document.getElementById("mobileHand");
    var endGameButton = document.getElementById("endGameButton");
    var modal = document.getElementById("myModal");
    var optionsEditor = document.getElementById("optionsEditor");
    var chatLog = document.getElementById("chatlog");
    var activityLog = document.getElementById("activityLog");
    var activityPanel = document.getElementById("activityPanel");
    var chatPanel = document.getElementById("chatPanel");
    var activityTab = document.getElementById("activityTab");
    var chatTab = document.getElementById("chatTab");
    var activityBadge = document.getElementById("activityBadge");
    var chatBadge = document.getElementById("chatBadge");
    var activityAlert = document.getElementById("activityAlert");
    var activityAlertMessage = document.getElementById("activityAlertMessage");
    var wildEditor = document.getElementById("wildEditor");
    var wildColorChoices = document.getElementById("wildColorChoices");
    var wildColor = document.getElementById("wildColor");
    var wildRank = document.getElementById("wildRank");
    var wildCardId = null;

    function setMessageTab(tab) {
        var showingActivity = tab === "activity";
        activityPanel.style.display = showingActivity ? "flex" : "none";
        chatPanel.style.display = showingActivity ? "none" : "block";
        activityTab.setAttribute("aria-selected", String(showingActivity));
        chatTab.setAttribute("aria-selected", String(!showingActivity));
        if (showingActivity) {
            activityUnread = 0;
            activityBadge.textContent = "";
        } else {
            chatUnread = 0;
            chatBadge.textContent = "";
        }
    }

    function addActivity(value) {
        if (!value || typeof value !== "object" ||
            typeof value.message !== "string") {
            return;
        }
        var id = typeof value.id === "string" ? value.id : null;
        if (id && activityIds[id]) {
            return;
        }
        if (!id) {
            activityCounter += 1;
            id = "client-activity-" + activityCounter;
        }
        activityIds[id] = true;
        recentActivityIds.push(id);
        if (recentActivityIds.length > 200) {
            delete activityIds[recentActivityIds.shift()];
        }

        var type = value.type === "error" || value.type === "system" ?
            value.type : "game";
        var entry = document.createElement("article");
        entry.className = "activity-entry activity-" + type;
        entry.setAttribute("data-activity-id", id);

        var heading = document.createElement("div");
        heading.className = "activity-entry-heading";
        heading.textContent = value.title || (type === "error" ?
            "Action error" : type === "system" ? "Game connection" : "Game update");
        entry.appendChild(heading);

        var message = document.createElement("div");
        message.textContent = value.message;
        entry.appendChild(message);

        var meta = document.createElement("div");
        meta.className = "activity-entry-meta";
        meta.textContent = value.scope === "you" ? "Only you" : "Everyone";
        entry.appendChild(meta);

        activityLog.appendChild(entry);
        while (activityLog.children.length > 100) {
            activityLog.removeChild(activityLog.firstChild);
        }
        activityLog.scrollTop = activityLog.scrollHeight;

        if (type === "error") {
            activityAlertMessage.textContent = value.message;
            activityAlert.style.display = "flex";
        }
        if (activityPanel.style.display === "none") {
            activityUnread += 1;
            activityBadge.textContent = activityUnread > 99 ?
                "99+" : String(activityUnread);
        }
    }

    function showError(message) {
        addActivity({
            type: "error",
            title: "Action error",
            message: String(message),
            scope: "you"
        });
    }

    function request(event, payload, onSuccess) {
        socket.emit(event, payload, function(result) {
            if (result && result.ok === false) {
                addActivity({
                    id: result.id,
                    type: "error",
                    title: "Action error",
                    message: result.error || "The server rejected that action.",
                    scope: "you"
                });
            } else {
                if (event === "bid" || event === "playCard") {
                    activityAlert.style.display = "none";
                }
                if (typeof onSuccess === "function") {
                    onSuccess(result);
                }
            }
        });
    }

    function addMessage(value) {
        var message = value;
        if (typeof value === "string") {
            try {
                message = JSON.parse(value);
            } catch (error) {
                showError("Received an invalid chat message.");
                return;
            }
        }
        var line = document.createElement("div");
        line.textContent = message.data || "";
        line.style.color = message.color || "#ffffff";
        chatLog.appendChild(line);
        while (chatLog.children.length > 200) {
            chatLog.removeChild(chatLog.firstChild);
        }
        chatLog.scrollTop = chatLog.scrollHeight;
        var isOwnMessage = message.isOwnMessage === true ||
            message.isOwnMessage !== false &&
                String(message.data || "").indexOf("You: ") === 0;
        if (!isOwnMessage && chatPanel.style.display === "none") {
            chatUnread += 1;
            chatBadge.textContent = chatUnread > 99 ? "99+" : String(chatUnread);
        }
    }

    function updateUserList(players) {
        var list = document.getElementById("userlist");
        var readyPlayerCount = state && state.phase === "lobby" ?
            players.filter(function(player) {
                return player.role === "player" && player.ready &&
                    player.status === "connected";
            }).length : 0;
        list.textContent = "";
        players.forEach(function(player) {
            var line = document.createElement("div");
            var displayedBid = player.bid === null || player.bid === undefined ?
                "█" : String(player.bid);
            var userText = player.role === "player" ?
                String(player.tricksWon || 0) + "/" +
                    displayedBid + "..." +
                    player.userName + " : " + String(player.score) :
                player.userName + " (" + player.role + ")";
            line.textContent = userText +
                (player.ready ? " - ready" : "") +
                (player.wasReadyAtDisconnect ? " - was ready" : "") +
                (state && state.phase === "bidding" && player.role === "player" &&
                    player.status === "connected" ?
                    player.bidSubmitted ? " - finished bidding" : " - still needs to bid" : "") +
                (player.status === "disconnected" ? " - disconnected" : "");
            line.style.color = player.status === "disconnected" ? "#ff0000" :
                state && state.phase === "bidding" && player.role === "player" ?
                    player.bidSubmitted ? "#008000" : "#cc0000" :
                    state && player.id === state.currentTurn ? "#0000ff" : player.color;
            if (player.id === publicId) {
                line.style.fontWeight = "bold";
            }
            if (player.status === "disconnected" && player.role === "player" &&
                state && state.self && state.self.role === "player") {
                var removeLabel = "Remove";
                if (state.phase !== "lobby" || player.wasReadyAtDisconnect) {
                    removeLabel = player.removalAcceptedByViewer ?
                        "Vote recorded (" + player.removalApprovalCount + "/" +
                            player.removalApprovalRequired + ")" :
                        "Remove (" + player.removalApprovalCount + "/" +
                            player.removalApprovalRequired + ")";
                }
                if (!(player.removalAcceptedByViewer &&
                    (state.phase !== "lobby" || player.wasReadyAtDisconnect))) {
                    var removeButton = document.createElement("button");
                    removeButton.type = "button";
                    removeButton.textContent = removeLabel;
                    removeButton.setAttribute("aria-label",
                        "Remove disconnected player " + player.userName);
                    removeButton.addEventListener("click", function() {
                        request("removePlayer", player.id);
                    });
                    line.appendChild(document.createTextNode(" "));
                    line.appendChild(removeButton);
                } else {
                    var voteStatus = document.createElement("span");
                    voteStatus.textContent = " " + removeLabel;
                    line.appendChild(voteStatus);
                }
            }
            var canMakeSpectator = state && state.phase === "lobby" && state.self &&
                state.self.role === "player" && player.role === "player" &&
                player.status === "connected" && player.id !== publicId &&
                (!player.ready && readyPlayerCount >= 2 ||
                    player.ready && readyPlayerCount > 2);
            if (canMakeSpectator) {
                var spectatorButton = document.createElement("button");
                spectatorButton.type = "button";
                spectatorButton.textContent = "Make spectator";
                spectatorButton.setAttribute("aria-label",
                    "Make " + player.userName + " a spectator");
                spectatorButton.addEventListener("click", function() {
                    request("makeSpectator", player.id);
                });
                line.appendChild(document.createTextNode(" "));
                line.appendChild(spectatorButton);
            }
            if (state && state.self && state.self.role === "player" &&
                player.role !== "player" && player.joinRequested &&
                state.phase !== "lobby" && !player.joinApproved &&
                !player.joinAcceptedByViewer) {
                var acceptButton = document.createElement("button");
                acceptButton.type = "button";
                acceptButton.className = "joinRequestButton";
                acceptButton.textContent = "Approve rejoin (" +
                    player.joinApprovalCount + "/" + player.joinApprovalRequired + ")";
                acceptButton.setAttribute("aria-label",
                    "Approve " + player.userName + " rejoining as a player");
                acceptButton.addEventListener("click", function() {
                    request("acceptJoin", player.id);
                });
                line.appendChild(acceptButton);
            } else if (state && state.self && state.self.role === "player" &&
                player.role !== "player" && player.joinRequested &&
                state.phase !== "lobby" && player.joinAcceptedByViewer &&
                !player.joinApproved) {
                var acceptedText = document.createElement("span");
                acceptedText.className = "joinRequestButton";
                acceptedText.textContent = "Approved by you (" +
                    player.joinApprovalCount + "/" + player.joinApprovalRequired + ")";
                line.appendChild(acceptedText);
            } else if (state && state.self && state.self.role === "player" &&
                player.role !== "player" && player.joinApproved) {
                var approvedText = document.createElement("span");
                approvedText.className = "joinRequestButton";
                approvedText.textContent = state.phase === "lobby" ?
                    "Rejoined" : "Rejoining when a slot is available";
                line.appendChild(approvedText);
            }
            if (state && state.self && player.id === publicId &&
                player.role !== "player") {
                var joinButton = document.createElement("button");
                joinButton.type = "button";
                joinButton.className = "joinRequestButton";
                joinButton.textContent = player.joinRequested ?
                    "Cancel rejoin" : "Rejoin as player";
                joinButton.addEventListener("click", function() {
                    request(player.joinRequested ? "cancelJoinRequest" : "requestJoin", null);
                });
                line.appendChild(joinButton);
            }
            list.appendChild(line);
        });
    }

    function cardLabel(card) {
        if (card.type === "number" || card.type === "wild" && card.configured) {
            return String(card.number);
        }
        return card.type.toUpperCase();
    }

    function openWildEditor(card) {
        if (!card || card.type !== "wild" || !state || !state.self ||
            state.self.role !== "player") {
            return;
        }
        wildCardId = card.id;
        wildColorChoices.textContent = "";
        var colors = state.dealColors || state.options.cardOptions.colors;
        colors.forEach(function(color, index) {
            var choice = document.createElement("button");
            choice.type = "button";
            choice.className = "wild-color-choice";
            choice.setAttribute("aria-label", "Color " + (index + 1));
            choice.setAttribute("aria-pressed", "false");
            choice.setAttribute("data-color", color);
            var swatch = document.createElement("span");
            swatch.className = "wild-color-swatch";
            swatch.setAttribute("aria-hidden", "true");
            swatch.style.backgroundColor = color;
            choice.appendChild(swatch);
            var label = document.createElement("span");
            label.textContent = "Color " + (index + 1);
            choice.appendChild(label);
            choice.addEventListener("click", function() {
                selectWildColor(color);
            });
            wildColorChoices.appendChild(choice);
        });
        if (card.configured) {
            selectWildColor(card.color);
            wildRank.value = String(card.number);
        } else {
            selectWildColor(colors[0]);
            wildRank.value = "";
        }
        wildEditor.style.display = "block";
    }

    function selectWildColor(color) {
        wildColor.value = color;
        wildColorChoices.querySelectorAll(".wild-color-choice").forEach(function(choice) {
            choice.setAttribute("aria-pressed",
                String(choice.getAttribute("data-color") === color));
        });
    }

    function attemptPlayCard(card) {
        if (state && state.phase === "bidding") {
            showError("You need to bid first.");
            return;
        }
        if (!state || state.phase !== "playing" || state.currentTurn !== publicId) {
            return;
        }
        if (card.type === "wild" && !card.configured) {
            showError("Edit the wild card before playing it.");
            return;
        }
        request("playCard", card.id);
    }

    function renderMobileHand() {
        mobileHand.textContent = "";
        if (window.innerWidth > 700 || !state || !state.self ||
            state.self.role !== "player") {
            mobileHand.style.display = "none";
            return;
        }

        var hand = state.self.hand || [];
        if (hand.length === 0) {
            if (state.phase !== "bidding" && state.phase !== "playing") {
                mobileHand.style.display = "none";
                return;
            }
            var message = document.createElement("div");
            message.className = "mobileHandMessage";
            message.textContent = state.zeroRound && state.phase === "bidding" ?
                "Your card is hidden until bidding ends." : "Waiting for your cards...";
            mobileHand.appendChild(message);
            mobileHand.style.display = "flex";
            return;
        }

        var canPlay = state.phase === "playing" && state.currentTurn === publicId;
        hand.forEach(function(card) {
            var cardContainer = card.type === "wild" ?
                document.createElement("div") : mobileHand;
            if (card.type === "wild") {
                cardContainer.className = "mobileWildCard";
                mobileHand.appendChild(cardContainer);
            }
            var cardButton = document.createElement("button");
            cardButton.type = "button";
            cardButton.className = "mobileHandCard";
            cardButton.textContent = cardLabel(card);
            cardButton.setAttribute("aria-label",
                card.type === "wild" && card.configured ?
                    "Wild " + card.color + " " + card.number : cardLabel(card));
            cardButton.style.backgroundColor =
                card.type === "number" || card.type === "wild" && card.configured ?
                    card.color : "#000000";
            cardButton.disabled = state.phase !== "bidding" && !canPlay;
            cardButton.addEventListener("click", function() {
                attemptPlayCard(card);
            });
            cardContainer.appendChild(cardButton);
            if (card.type === "wild") {
                var editButton = document.createElement("button");
                editButton.type = "button";
                editButton.className = "mobileWildEdit";
                editButton.textContent = "Edit Wild";
                editButton.setAttribute("aria-label", "Edit wild card");
                editButton.addEventListener("click", function() {
                    openWildEditor(card);
                });
                cardContainer.appendChild(editButton);
            }
        });
        mobileHand.style.display = "flex";
    }

    function drawCard(card, x, y, width, height, faceDown) {
        var cardType = faceDown ? "none" : card.type;
        var numberFace = cardType === "number" ||
            cardType === "wild" && card.configured;
        var cardColor = faceDown ? "#ffffff" :
            (numberFace ? card.color : "#000000");
        var label = faceDown ? "none" : cardLabel(card);
        context.fillStyle = cardColor || "#000000";
        context.fillRect(x, y, width, height);
        context.strokeStyle = "#000000";
        context.lineWidth = 2;
        context.strokeRect(x, y, width, height);
        context.fillStyle = "#ffffff";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.font = "bold " + Math.max(12, Math.floor(height / 5)) + "px Arial";
        if (numberFace) {
            context.fillStyle = "#ffffff";
            context.strokeStyle = "#000000";
            context.font = "bold " + Math.max(12, Math.floor(height / 2.5)) + "px Arial";
            var numberY = cardType === "wild" ? y + height * 0.4 : y + height / 2;
            context.strokeText(label, x + width / 2, numberY);
            context.fillText(label, x + width / 2, numberY);
            if (cardType === "wild") {
                var buttonWidth = width * 0.62;
                var buttonHeight = Math.max(10, height * 0.15);
                context.fillStyle = "#000000";
                context.fillRect(
                    x + (width - buttonWidth) / 2,
                    y + height * 0.78,
                    buttonWidth,
                    buttonHeight
                );
                context.fillStyle = "#ffffff";
                context.font = "bold " + Math.max(6, Math.floor(buttonHeight * 0.55)) +
                    "px Arial";
                context.fillText("Edit Wild", x + width / 2, y + height * 0.855);
            }
            return;
        }
        if (cardType === "wild") {
            context.fillStyle = "#ffffff";
            context.textAlign = "center";
            context.font = "bold " + Math.max(10, Math.floor(width / 4)) + "px Arial";
            context.fillText("WILD", x + width / 2, y + height * 0.4);
            var wildButtonWidth = width * 0.72;
            var wildButtonHeight = Math.max(10, height * 0.15);
            context.fillStyle = "#000000";
            context.fillRect(
                x + (width - wildButtonWidth) / 2,
                y + height * 0.78,
                wildButtonWidth,
                wildButtonHeight
            );
            context.fillStyle = "#ffffff";
            context.font = "bold " + Math.max(6, Math.floor(wildButtonHeight * 0.55)) +
                "px Arial";
            context.fillText("Edit Wild", x + width / 2, y + height * 0.855);
            return;
        }
        context.save();
        context.translate(x + width / 2, y + height / 2);
        context.rotate(Math.atan(height / width));
        context.fillStyle = cardType === "none" ? "#ffffff" : "#ffffff";
        context.strokeStyle = "#666666";
        context.font = "bold " + Math.max(10, Math.floor(width / Math.max(label.length * 0.62, 3))) +
            "px Arial";
        context.strokeText(label, 0, 0);
        context.fillText(label, 0, 0);
        context.restore();
    }

    function drawSeatCard(card, x, y, width, height, faceDown, angle) {
        context.save();
        context.translate(x + width / 2, y + height / 2);
        context.rotate(angle);
        drawCard(card, -width / 2, -height / 2, width, height, faceDown);
        context.restore();
    }

    function drawBoard() {
        var width = canvas.clientWidth;
        var height = canvas.clientHeight;
        if (!width || !height) {
            return;
        }
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        context.fillStyle = "#cccccc";
        context.fillRect(0, 0, width, height);
        cardBounds = [];
        if (!state) {
            context.fillStyle = "#ffffff";
            context.textAlign = "center";
            context.font = "22px Arial";
            context.fillText("Connecting to RAGE...", width / 2, height / 2);
            return;
        }

        var players = (state.players || []).filter(function(player) {
            return player.role === "player";
        });
        var centerX = width / 2;
        var tableSize = Math.min(width * 0.37, height * 0.6);
        var viewport = window.visualViewport;
        var viewportBottom = viewport ?
            viewport.offsetTop + viewport.height : window.innerHeight || height;
        var canvasTop = canvas.getBoundingClientRect().top;
        var visibleHeight = Math.max(0, Math.min(height, viewportBottom - canvasTop));
        var hand = state.self && state.self.hand ? state.self.hand : [];
        var cardSpacing = width / Math.max(hand.length, 10);
        var handWidthRatio = width <= 600 ? 0.9 : 0.64;
        var cardWidth = Math.min(height * 0.13, cardSpacing * handWidthRatio);
        var cardHeight = cardWidth * 1.3;
        var handY = visibleHeight - cardHeight - Math.max(12, width * 0.03);
        var tableMargin = Math.max(8, width * 0.01);
        var availableTableSize = Math.max(0, Math.min(
            width - tableMargin * 2,
            handY - tableMargin * 2
        ));
        var tableBackgroundSize = tableSize;
        var nameFontSize = Math.max(16, Math.min(28, tableSize / 16));
        if (players.length > 5 && availableTableSize > 0) {
            for (var attempt = 0; attempt < 8; attempt += 1) {
                nameFontSize = Math.max(12, Math.min(28, tableSize / 16));
                context.font = "bold " + nameFontSize + "px Arial";
                var widestName = 0;
                players.forEach(function(player) {
                    widestName = Math.max(
                        widestName,
                        context.measureText(player.userName).width
                    );
                });
                var nameRadius = Math.sqrt(
                    Math.pow(tableSize * 0.72, 2) + Math.pow(widestName / 2, 2)
                );
                tableBackgroundSize = 2 * (nameRadius + nameFontSize);
                if (tableBackgroundSize <= availableTableSize) {
                    break;
                }
                tableSize *= availableTableSize / tableBackgroundSize;
            }
            tableBackgroundSize = Math.min(tableBackgroundSize, availableTableSize);
        }
        var centerY = height * 0.42;
        if (players.length > 5) {
            centerY = Math.max(
                tableMargin + tableBackgroundSize / 2,
                Math.min(centerY, handY - tableMargin - tableBackgroundSize / 2)
            );
        }
        var tableLeft = centerX - tableBackgroundSize / 2;
        var tableTop = centerY - tableBackgroundSize / 2;
        context.fillStyle = "#777777";
        context.fillRect(tableLeft, tableTop, tableBackgroundSize, tableBackgroundSize);

        var step = (Math.PI * 2) / Math.max(4, players.length);
        var selfIndex = players.findIndex(function(player) {
            return player.id === publicId;
        });
        if (selfIndex < 0) {
            selfIndex = 0;
        }
        players.forEach(function(player, index) {
            var relativeIndex = (index - selfIndex + players.length) % players.length;
            var angle = relativeIndex * step;
            context.textAlign = "center";
            context.fillStyle = player.status === "disconnected" ? "#ff0000" :
                state.phase === "bidding" ?
                    player.bidSubmitted ? "#008000" : "#cc0000" :
                    player.id === state.currentTurn ? "#0000ff" : "#ffffff";
            context.font = "bold " + nameFontSize + "px Arial";
            context.save();
            context.translate(centerX, centerY);
            context.rotate(angle);
            var nameY = player.id === publicId ?
                Math.min(tableSize * 0.72, handY - centerY - 14) : tableSize * 0.72;
            context.fillText(player.userName, 0, nameY);
            context.restore();

            var visibleTable = state.trickReveal ? state.lastTrick : state.table;
            var playedCard = (visibleTable || []).filter(function(entry) {
                return entry.playerId === player.id;
            })[0];
            var visibleCard = playedCard ? playedCard.card : player.faceUpCard;
            var cardWidth = Math.min(100, tableSize * 0.22);
            var cardHeight = cardWidth * 1.3;
            var cardCenterX = centerX - Math.sin(angle) * tableSize * 0.35;
            var cardCenterY = centerY + Math.cos(angle) * tableSize * 0.35;
            drawSeatCard(
                visibleCard || { type: "none", color: "#ffffff" },
                cardCenterX - cardWidth / 2,
                cardCenterY - cardHeight / 2,
                cardWidth,
                cardHeight,
                !visibleCard,
                angle
            );

            context.font = "bold " + Math.max(14, Math.min(24, tableSize / 19)) + "px Arial";
            context.save();
            context.translate(centerX, centerY);
            context.rotate(angle);
            context.textAlign = "center";
            context.fillStyle = state.trickReveal && player.id === state.lastTrickWinner ?
                "#00ff00" : player.id === state.currentTurn ? "#0000ff" :
                player.status === "disconnected" ? "#ff0000" : "#ffffff";
            context.fillText("score", -tableSize * 0.22, tableSize * 0.5);
            context.fillText(String(player.score), -tableSize * 0.22, tableSize * 0.56);
            context.fillText(
                state.phase === "bidding" && player.bid === null ?
                    "0" : String(player.tricksWon || 0),
                tableSize * 0.2,
                tableSize * 0.5
            );
            context.fillRect(tableSize * 0.14, tableSize * 0.54, tableSize * 0.12, 4);
            context.fillText(
                state.phase === "bidding" && player.bid === null ?
                    "█" : String(player.bid === null ? "-" : player.bid),
                tableSize * 0.2,
                tableSize * 0.6
            );
            context.restore();
        });

        hand.forEach(function(card, index) {
            var x = centerX + (index - Math.floor(hand.length / 2) + 0.5) *
                cardSpacing - cardWidth / 2;
            if (window.innerWidth > 700) {
                drawCard(card, x, handY, cardWidth, cardHeight, false);
                cardBounds.push({
                    id: card.id,
                    x: x,
                    y: handY,
                    width: cardWidth,
                    height: cardHeight,
                    editWild: card.type === "wild",
                    editTop: handY + cardHeight * 0.76
                });
            }
        });
        if (state.trumpCard) {
            var trumpWidth = Math.min(90, tableSize * 0.18);
            var trumpHeight = trumpWidth * 1.3;
            drawCard(state.trumpCard, centerX - trumpWidth / 2,
                centerY - trumpHeight / 2, trumpWidth, trumpHeight, false);
        } else {
            context.fillStyle = "#ffffff";
            context.textAlign = "center";
            context.font = "16px Arial";
            context.fillText("No trump", centerX, centerY);
        }
        if (window.innerWidth > 700 && state.zeroRound &&
            state.phase === "bidding" && state.self &&
            state.self.role === "player") {
            context.fillStyle = "#ffffff";
            context.textAlign = "center";
            context.font = "14px Arial";
            context.fillText("Your card is hidden until bidding ends.", centerX, visibleHeight - 12);
        }
    }

    function updateBidControls() {
        var canBid = state && state.phase === "bidding" && state.self &&
            state.self.role === "player";
        bidOverlay.style.display = canBid ? "flex" : "none";
        if (!canBid) {
            return;
        }
        var bidArray = document.getElementById("bidArray");
        bidArray.textContent = "";
        for (var bid = 0; bid <= state.roundSize; bid += 1) {
            var button = document.createElement("button");
            button.type = "button";
            button.className = "bidButton";
            if (state.self.bid === bid) {
                button.classList.add("selected");
                button.setAttribute("aria-pressed", "true");
            } else {
                button.setAttribute("aria-pressed", "false");
            }
            button.textContent = String(bid);
            button.setAttribute("data-bid", String(bid));
            bidArray.appendChild(button);
        }
        document.getElementById("bidHelp").textContent =
            "Your bid is private and can be revised until everyone has picked. " +
            "Green names have bid; red names still need to bid.";
        document.getElementById("leadMessage").style.display =
            state.leader === publicId ? "block" : "none";
    }

    function updateState(nextState) {
        state = nextState;
        if (state.phase === "lobby") {
            endGamePrompted = false;
        }
        titleBar.style.display = state.phase === "lobby" ? "flex" : "none";
        subtitle.style.display = state.phase === "lobby" ? "flex" : "none";
        lobbyControls.style.display = state.phase === "lobby" ? "flex" : "none";
        if (state.self) {
            publicId = state.self.playerId;
            userNameInput.value = state.self.userName;
            readyButton.textContent = state.self.ready ? "Not ready" : "Ready";
            readyButton.disabled = state.self.role !== "player" ||
                state.phase !== "lobby";
            makeSpectatorButton.style.display =
                state.self.role === "player" && state.phase === "lobby" ?
                    "inline-block" : "none";
            spectatorNameControls.style.display =
                state.self.role === "spectator" && state.phase !== "lobby" ?
                    "flex" : "none";
            spectatorUserName.value = state.self.userName;
            endGameButton.style.display =
                endGamePrompted && state.phase !== "lobby" &&
                    state.self.role === "player" ?
                    "inline-block" : "none";
            subtitle.textContent = "You are " + state.self.role + " - " + state.phase;
            subtitle.style.backgroundColor = "#888888";
        } else {
            endGameButton.style.display = "none";
        }
        updateUserList(state.players || []);
        updateBidControls();
        drawBoard();
        renderMobileHand();
    }

    function fillOptions(options) {
        var roundsBody = document.querySelector("#numCardTable tbody");
        var colorsBody = document.querySelector("#colorCardTable tbody");
        roundsBody.textContent = "";
        colorsBody.textContent = "";
        options.cardsForRounds.forEach(function(round, index) {
            var row = roundsBody.insertRow();
                var lockedRound = state && state.phase !== "lobby" &&
                    rules && index <= rules.roundIndex;
                var selectCell = row.insertCell();
                var checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.name = "record";
                checkbox.disabled = Boolean(lockedRound);
                selectCell.appendChild(checkbox);
            row.insertCell().textContent = String(index + 1);
            var input = document.createElement("input");
            input.type = "number";
            input.min = "0";
            input.max = "20";
            input.value = String(round);
            input.disabled = Boolean(lockedRound);
            row.insertCell().appendChild(input);
        });
        options.cardOptions.colors.forEach(function(color) {
            var row = colorsBody.insertRow();
            var selectCell = row.insertCell();
            var checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.name = "record";
            selectCell.appendChild(checkbox);
            var input = document.createElement("input");
            input.type = "color";
            input.value = color;
            row.insertCell().appendChild(input);
        });
        document.getElementById("numPerSuit").value =
            String(options.cardOptions.numPerSuit);
        document.getElementById("useTrump").checked = options.useTrump !== false;
        document.getElementById("wildCount").value = String(
            options.wildCount === undefined ? 2 : options.wildCount
        );
    }

    function drawCardsInPlayPreview(options) {
        var preview = document.getElementById("cardsInPlay");
        var previewContext = preview.getContext("2d");
        var width = preview.clientWidth || 480;
        var height = 150;
        var colors = options.cardOptions.colors;
        var highest = options.cardOptions.numPerSuit - 1;
        preview.width = width;
        preview.height = height;
        previewContext.fillStyle = "#ffffff";
        previewContext.fillRect(0, 0, width, height);
        var margin = 8;
        var gap = 4;
        var cardWidth = Math.min(64,
            (width - margin * 2 - gap * Math.max(colors.length - 1, 0)) /
                Math.max(colors.length, 1));
        var cardHeight = Math.min(118, cardWidth * 1.3);
        var totalWidth = colors.length * cardWidth + Math.max(colors.length - 1, 0) * gap;
        var startX = Math.max(margin, (width - totalWidth) / 2);
        var startY = (height - cardHeight) / 2;
        colors.forEach(function(color, index) {
            var number = highest - (index % (highest + 1));
            var x = startX + index * (cardWidth + gap);
            previewContext.fillStyle = color;
            previewContext.fillRect(x, startY, cardWidth, cardHeight);
            previewContext.strokeStyle = "#000000";
            previewContext.strokeRect(x, startY, cardWidth, cardHeight);
            previewContext.fillStyle = "#ffffff";
            previewContext.textAlign = "center";
            previewContext.textBaseline = "middle";
            previewContext.font = "bold " +
                Math.max(10, Math.floor(cardHeight / 2.5)) + "px Arial";
            previewContext.strokeText(String(number), x + cardWidth / 2,
                startY + cardHeight / 2);
            previewContext.fillText(String(number), x + cardWidth / 2,
                startY + cardHeight / 2);
        });
    }

    function showRules(data) {
        rules = data;
        document.getElementById("playercount").textContent =
            data.minPlayers + "-" + data.maxPlayers +
                (data.nextMaxPlayers !== data.maxPlayers ?
                    " (after game: " + data.nextMaxPlayers + ")" : "");
        document.getElementById("trumpRules").textContent =
            "Trump is " + (data.options.useTrump === false ? "off" : "on") +
            (data.options.useTrump === false ? "." :
                ". A fresh numbered trump is dealt each round and after a trick with an out card.") +
            (state && state.phase !== "lobby" ?
                " Changes apply to the next deal." : "");
        document.getElementById("wildRules").textContent =
            data.options.wildCount + " wild cards per deck. Edit a wild's color and rank " +
            "before playing; it follows suit as selected. A leading wild sets the suit for " +
            "that trick.";
        var body = document.querySelector("#myTable tbody");
        body.textContent = "";
        data.options.cardsForRounds.forEach(function(round, index) {
            var row = body.insertRow();
            row.insertCell().textContent = String(index + 1);
            row.insertCell().textContent = String(round);
        });
        drawCardsInPlayPreview(data.options);
        fillOptions(data.options);
        document.getElementById("optionsTiming").textContent =
            state && state.phase !== "lobby" ?
                "Current and completed rounds are locked. Other changes apply to future deals; the player cap changes after the game ends." :
                "Changes apply to future deals. The player cap updates immediately in the lobby.";
        if (editingOptions) {
            editingOptions = false;
            optionsEditor.style.display = "block";
            modal.style.display = "none";
        } else {
            modal.style.display = "block";
        }
    }

    document.getElementById("nameButton").addEventListener("click", function() {
        request("userName", userNameInput.value);
        localStorage.setItem("rageUserName", userNameInput.value);
    });
    document.getElementById("spectatorNameButton").addEventListener("click", function() {
        request("userName", spectatorUserName.value);
        localStorage.setItem("rageUserName", spectatorUserName.value);
    });
    makeSpectatorButton.addEventListener("click", function() {
        request("makeSpectator", null);
    });
    readyButton.addEventListener("click", function() {
        if (state && state.self) {
            request("ready", !state.self.ready);
        }
    });
    endGameButton.addEventListener("click", function() {
        if (endGamePrompted && state && state.phase !== "lobby" && state.self &&
            state.self.role === "player" &&
            window.confirm("End the game for everyone and return to the lobby?")) {
            request("endGame", null);
        }
    });
    document.getElementById("rulesButton").addEventListener("click", function() {
        request("getRules");
    });
    document.getElementById("myBtn").addEventListener("click", function() {
        request("getRules");
    });
    document.getElementById("optionsButton").addEventListener("click", function() {
        editingOptions = true;
        request("getRules");
    });
    document.getElementById("changeRule").addEventListener("click", function() {
        modal.style.display = "none";
        optionsEditor.style.display = "block";
        if (rules) {
            fillOptions(rules.options);
        }
    });
    document.getElementById("submitOptions").addEventListener("click", function() {
        var cardsForRounds = Array.prototype.map.call(
            document.querySelectorAll("#numCardTable tbody input[type=number]"),
            function(input) { return Number(input.value); }
        );
        var colors = Array.prototype.map.call(
            document.querySelectorAll("#colorCardTable tbody input[type=color]"),
            function(input) { return input.value; }
        );
        request("options", {
            cardsForRounds: cardsForRounds,
            cardOptions: {
                colors: colors,
                numPerSuit: Number(document.getElementById("numPerSuit").value)
            },
            useTrump: document.getElementById("useTrump").checked,
            wildCount: Number(document.getElementById("wildCount").value)
        }, function() {
            optionsEditor.style.display = "none";
        });
    });
    document.getElementById("submitWild").addEventListener("click", function() {
        if (wildCardId === null) {
            return;
        }
        if (!wildColor.value) {
            showError("Select a color for the wild card.");
            return;
        }
        if (!wildRank.value.trim() || !Number.isSafeInteger(Number(wildRank.value))) {
            showError("Select a whole-number rank for the wild card.");
            return;
        }
        request("setWild", {
            cardId: wildCardId,
            color: wildColor.value,
            number: Number(wildRank.value)
        }, function() {
            wildEditor.style.display = "none";
            wildCardId = null;
        });
    });
    document.getElementById("removeRounds").addEventListener("click", function() {
        document.querySelectorAll("#numCardTable tbody tr").forEach(function(row) {
            if (row.querySelector("input[name=record]:checked")) {
                row.parentNode.removeChild(row);
            }
        });
        document.querySelectorAll("#numCardTable tbody tr").forEach(function(row, index) {
            row.cells[1].textContent = String(index + 1);
        });
    });
    document.getElementById("removeColors").addEventListener("click", function() {
        document.querySelectorAll("#colorCardTable tbody tr").forEach(function(row) {
            if (row.querySelector("input[name=record]:checked")) {
                row.parentNode.removeChild(row);
            }
        });
    });
    document.getElementById("addRound").addEventListener("click", function() {
        var body = document.querySelector("#numCardTable tbody");
        var row = body.insertRow();
        var selectCell = row.insertCell();
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "record";
        selectCell.appendChild(checkbox);
        row.insertCell().textContent = String(body.rows.length);
        var input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.max = "20";
        input.value = String(Number(document.getElementById("rn").value) || 0);
        row.insertCell().appendChild(input);
    });
    document.getElementById("addcolor").addEventListener("click", function() {
        var body = document.querySelector("#colorCardTable tbody");
        var row = body.insertRow();
        var selectCell = row.insertCell();
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "record";
        selectCell.appendChild(checkbox);
        var input = document.createElement("input");
        input.type = "color";
        input.value = document.getElementById("newCardColor").value;
        row.insertCell().appendChild(input);
    });
    document.querySelectorAll(".modal .close").forEach(function(button) {
        button.addEventListener("click", function() {
            modal.style.display = "none";
            optionsEditor.style.display = "none";
        });
    });
    document.getElementById("chatForm").addEventListener("submit", function(event) {
        event.preventDefault();
        var input = document.getElementById("message");
        if (input.value.trim()) {
            request("message", JSON.stringify({ message: input.value }));
            input.value = "";
        }
    });
    document.getElementById("bidArray").addEventListener("click", function(event) {
        var bid = event.target.getAttribute("data-bid");
        if (bid !== null) {
            request("bid", Number(bid));
        }
    });
    canvas.addEventListener("click", function(event) {
        if (!state || !state.self || state.self.role !== "player") {
            return;
        }
        var rect = canvas.getBoundingClientRect();
        var x = event.clientX - rect.left;
        var y = event.clientY - rect.top;
        cardBounds.some(function(card) {
            if (x >= card.x && x <= card.x + card.width &&
                y >= card.y && y <= card.y + card.height) {
                var heldCard = (state.self.hand || []).filter(function(item) {
                    return item.id === card.id;
                })[0];
                if (!heldCard) {
                    return true;
                }
                if (card.editWild && y >= card.editTop) {
                    openWildEditor(heldCard);
                } else {
                    attemptPlayCard(heldCard);
                }
                return true;
            }
            return false;
        });
    });

    window.closeModal = function() {
        modal.style.display = "none";
        optionsEditor.style.display = "none";
        wildEditor.style.display = "none";
    };
    window.closeWildEditor = function() {
        wildEditor.style.display = "none";
        wildCardId = null;
    };
    window.stopclick = function(event) { event.stopPropagation(); };
    activityTab.addEventListener("click", function() {
        setMessageTab("activity");
    });
    chatTab.addEventListener("click", function() {
        setMessageTab("chat");
    });
    document.getElementById("dismissActivityAlert").addEventListener("click", function() {
        activityAlert.style.display = "none";
    });
    document.getElementById("closeWildEditor").addEventListener("click", function() {
        window.closeWildEditor();
    });
    setMessageTab("activity");

    function redraw() {
        drawBoard();
        renderMobileHand();
    }

    window.resizeCanvas = redraw;

    socket.on("connect", function() {
        subtitle.textContent = "Joining game...";
        socket.emit("join", {
            token: localStorage.getItem("rageReconnectToken"),
            userName: localStorage.getItem("rageUserName") || userNameInput.value || "Player"
        });
    });
    socket.on("joined", function(player) {
        if (player.token) {
            localStorage.setItem("rageReconnectToken", player.token);
        }
        publicId = player.playerId;
        userNameInput.value = player.userName;
        subtitle.textContent = "Connected as " + player.userName;
    });
    socket.on("gameState", updateState);
    socket.on("userList", updateUserList);
    socket.on("message", addMessage);
    socket.on("activity", addActivity);
    socket.on("endGamePrompt", function() {
        if (state && state.phase !== "lobby" && state.self &&
            state.self.role === "player") {
            endGamePrompted = true;
            endGameButton.style.display = "inline-block";
        }
    });
    socket.on("rules", showRules);
    socket.on("optionsUpdated", function(data) {
        showRules(data);
        optionsEditor.style.display = "none";
    });
    socket.on("serverError", function(error) {
        addActivity({
            id: error && error.id,
            type: "error",
            title: "Action error",
            message: error && error.error ?
                error.error : "The server rejected that action.",
            scope: "you"
        });
    });
    socket.on("disconnect", function() {
        subtitle.textContent = "Disconnected. Reconnecting...";
        readyButton.disabled = true;
    });
    window.addEventListener("resize", redraw);
    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", redraw);
        window.visualViewport.addEventListener("scroll", redraw);
    }
    redraw();
}());
