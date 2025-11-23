import { io, Socket } from 'socket.io-client';

export class Network {
    private static instance: Network;
    public socket: Socket;
    private callbacks: Record<string, Function> = {};

    private constructor() {
        this.socket = io('http://localhost:3002'); // Changed to match new backend port
        this.setupListeners();
    }

    public static getInstance(): Network {
        if (!Network.instance) {
            Network.instance = new Network();
        }
        return Network.instance;
    }

    private setupListeners() {
        this.socket.on('connect', () => {
            console.log('Connected to server', this.socket.id);
        });

        this.socket.on('room_state', (state: any) => {
            if (this.callbacks.onRoomState) this.callbacks.onRoomState(state);
        });

        this.socket.on('game_start', (data: any) => {
            if (this.callbacks.onGameStart) this.callbacks.onGameStart(data);
        });

        this.socket.on('state_update', (data: any) => {
            if (this.callbacks.onStateUpdate) this.callbacks.onStateUpdate(data);
        });

        this.socket.on('game_over', (data: any) => {
            if (this.callbacks.onGameOver) this.callbacks.onGameOver(data);
        });

        this.socket.on('error', (data: any) => {
            console.error("Socket Error:", data);
            alert(data.message);
        });

        this.socket.on('player_update', (data: any) => {
            if (this.callbacks.onPlayerUpdate) this.callbacks.onPlayerUpdate(data);
        });

        this.socket.on('monster_update', (data: any) => {
            if (this.callbacks.onMonsterUpdate) this.callbacks.onMonsterUpdate(data);
        });

        this.socket.on('combat_event', (data: any) => {
            if (this.callbacks.onCombatEvent) this.callbacks.onCombatEvent(data);
        });

        this.socket.on('world_snapshot', (data: any) => {
            if (this.callbacks.onWorldSnapshot) this.callbacks.onWorldSnapshot(data);
        });

        this.socket.on('entity_update', (data: any) => {
            if (this.callbacks.onEntityUpdate) this.callbacks.onEntityUpdate(data);
        });

        this.socket.on('entity_removed', (data: any) => {
            if (this.callbacks.onEntityRemoved) this.callbacks.onEntityRemoved(data);
        });

        this.socket.on('monster_attack', (data: any) => {
            if (this.callbacks.onMonsterAttack) this.callbacks.onMonsterAttack(data);
        });
    }

    public setCallbacks(callbacks: Record<string, Function>) {
        this.callbacks = { ...this.callbacks, ...callbacks };
    }

    public createRoom(playerName: string) {
        this.socket.emit('create_room', { playerName });
    }

    public joinRoom(roomId: string, playerName: string) {
        this.socket.emit('join_room', { roomId, playerName });
    }

    public leaveRoom() {
        this.socket.emit('leave_room');
    }

    public setReady(team: any[]) {
        this.socket.emit('player_ready', { team });
    }

    public sendInput(input: any) {
        this.socket.emit('input', input);
    }

    sendPlayerUpdate(data: any) {
        this.socket.emit('player_update', data);
    }

    sendMonsterUpdate(data: any) {
        this.socket.emit('monster_update', data);
    }

    sendGameStateSync(data: any) {
        this.socket.emit('game_state_sync', data);
    }

    sendCombatEvent(data: any) {
        this.socket.emit('combat_event', data);
    }

    sendPlayerAction(data: any) {
        this.socket.emit('player_action', data);
    }
}
