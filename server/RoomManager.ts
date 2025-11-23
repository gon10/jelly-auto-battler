
import { Server, Socket } from 'socket.io';
import { Room } from './Room';

export class RoomManager {
    private rooms: Map<string, Room> = new Map();
    private playerRoomMap: Map<string, string> = new Map(); // socketId -> roomId

    constructor(private io: Server) { }

    createRoom(socket: Socket, playerName: string) {
        const roomId = Math.random().toString(36).substring(2, 6).toUpperCase();
        const room = new Room(roomId, this.io);
        this.rooms.set(roomId, room);

        this.joinRoom(socket, roomId, playerName);
    }

    joinRoom(socket: Socket, roomId: string, playerName: string) {
        const room = this.rooms.get(roomId);
        if (!room) {
            socket.emit('error', { message: 'Room not found' });
            return;
        }

        if (room.isFull()) {
            socket.emit('error', { message: 'Room is full' });
            return;
        }

        if (room.hasStarted()) {
            socket.emit('error', { message: 'Game already started' });
            return;
        }

        // Leave previous room if any
        if (this.playerRoomMap.has(socket.id)) {
            this.leaveRoom(socket);
        }

        // Join socket first so they receive the broadcast from addPlayer
        socket.join(roomId);

        const success = room.addPlayer(socket, playerName);
        if (success) {
            this.playerRoomMap.set(socket.id, roomId);
            socket.emit('room_joined', { roomId, playerId: socket.id });
        } else {
            socket.leave(roomId);
            socket.emit('error', { message: 'Failed to join room' });
        }
    }

    leaveRoom(socket: Socket) {
        const roomId = this.playerRoomMap.get(socket.id);
        if (roomId) {
            const room = this.rooms.get(roomId);
            if (room) {
                room.removePlayer(socket.id);
                if (room.isEmpty()) {
                    this.rooms.delete(roomId);
                }
            }
            this.playerRoomMap.delete(socket.id);
            socket.leave(roomId);
        }
    }

    playerReady(socket: Socket, team: any[]) {
        const roomId = this.playerRoomMap.get(socket.id);
        if (roomId) {
            const room = this.rooms.get(roomId);
            room?.setPlayerReady(socket.id, team);
        }
    }
}
