const comms = require("allgameplugin");
const app = comms.clientFiles()
const io = comms.createServer({keepSockets:true, standAlonePort:8080},(gameID)=>{return true})
const rageFunctions = require('./rageFunctions.js')
const rageStateMachineClass = require('./rageStateMachine.js')

app.use("./htmlRage")

const GameColors = {
    Spectator: "rgb(68, 68, 68)",
    Server: "rgb(255, 255, 0)",
    Ready: "rgb(0, 255, 0)",
    NotReady: "rgb(255, 0, 0)",
    NotYourTurn: "rgb(0, 0, 255)",
    GameError: "rgb(255, 0, 0)",
}

const rageStateMachine = new rageStateMachineClass.machine()
rageStateMachine.main()

io.sockets.on('connection',function(socket){
    socket.userData = {};
    rageStateMachine.addPlayer(socket.id)

    comms.message(socket,'connection established',GameColors.Server)

    console.log("Socket.io Connection with client " + socket.id +" established");

    socket.on("disconnect",function() {
		comms.message( io.sockets, "" + socket.userData.userName + " has left.", GameColors.Server);
		comms.message( io.sockets, "Type 'kick' to kick disconnected players", GameColors.Server);
        console.log("disconnected: " + socket.userData.userName + ": " + socket.id);
    });

    socket.on('oldId', function(id){
		console.log("oldID:", id);
        let oldPlayer = rageStateMachine.players.findIndex((player)=>{id == player.ID})
        if(oldPlayer != -1){
            console.log("found old player!", rageStateMachine.players[oldPlayer].userData.username, socket.userData.userName);
            socket.userData = rageStateMachine.players[oldPlayer].userData;
            rageStateMachine.players[oldPlayer] = socket.userData;
            socket.emit('cards', socket.userData.cards);
            updateTurnColor();
        } else {
            console.log("new player");
        }
		
	});

    socket.on("userName", function(userName) {
        socket.userData.userName = userName;
        rageStateMachine.updatePlayerName(socket.id,userName);
        //socket.userData.ready = false;
        console.log("added new user: " + socket.userData.userName);
		comms.message(io.sockets, "" + socket.userData.userName + " has joined!", GameColors.Server);
        updateUsers();
    });

    socket.on("ready", function(ready) {
        rageStateMachine.currentState.updatePlayerReady(rageStateMachine.players,socket.id,ready);
        socket.emit('showBoard', {
            titleColor:GameColors[ready ? "Ready" : "NotReady"],
            displayGameBoard:rageStateMachine.currentState.name == "LOBBY"
        });
        updateUsers();
    });

    socket.on('receiveBid',function(bidAmount) {
        rageStateMachine.currentState.updateBid(rageStateMachine.players,socket.id,bidAmount);
    });

    socket.on('cardSelected',async function(card){
        player = rageStateMachine.getPlayerInfo(rageStateMachine,socket.id)
        if (player.hand.some((handCard)=>{handCard == card})){
            const turnState = await player.myTurn
            rageFunctions.playedCard(card,player.hand,turnState.ledSuit).then(
                (result)=>{
                    player.setTablePlay(result)
                    player.hand = result.cards
                },
                (reject)=>{
                    socket.emit('message',reject.message)
                }
            )  
            
        }
        
    });
})
//send showBoard to all users when rageStateMachine allReady is resolved
rageStateMachine.allReady.then(()=>{
    io.sockets.emit('showBoard',{
        titleColor:GameColors.NotYourTurn,
        displayGame:true
    })
})
/**
 * Updates the users array by mapping over the players in the rageStateMachine.
 * For each player, it extracts all attributes except for the 'cards' attribute.
 * 
 * @function updateUsers
 * @returns {void} This function does not return anything.
 */
function updateUsers(){
    let users = []
    users = rageStateMachine.players.map((player) => {
        //By listing the attributes we want to exclude, we can extract all other attributes
        const { cards,id, ...userDataWithoutCards } = player;
        return userDataWithoutCards;
    });
    io.sockets.emit('userList',users)
}