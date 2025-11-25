
import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import cors from 'cors';
import { RoomManager } from './RoomManager';

const app = express();
app.use(cors());

const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: {
        origin: "*", // Allow all for dev
        methods: ["GET", "POST"]
    }
});

const roomManager = new RoomManager(io);

io.on('connection', (socket: Socket) => {
    console.log('Client connected:', socket.id);

    socket.on('create_room', (data: { playerName: string }) => {
        roomManager.createRoom(socket, data.playerName);
    });

    socket.on('join_room', (data: { roomId: string, playerName: string }) => {
        roomManager.joinRoom(socket, data.roomId, data.playerName);
    });

    socket.on('leave_room', () => {
        roomManager.leaveRoom(socket);
    });

    socket.on('player_ready', (data: { team: any[] }) => {
        roomManager.playerReady(socket, data.team);
    });

    // player_update and player_action events are handled directly by Room.addPlayer()

    socket.on('disconnect', () => {
        console.log('Client disconnected:', socket.id);
        roomManager.leaveRoom(socket);
    });
});

const PORT = 3002; // Changed from 3001 to avoid conflict when Vite uses 3001
httpServer.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
