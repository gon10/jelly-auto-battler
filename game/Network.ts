import { io, Socket } from 'socket.io-client';

// Determine server URL based on environment
const getServerUrl = (): string => {
    // In production, connect via the same host (nginx will proxy /socket.io/)
    if (import.meta.env.PROD) {
        return window.location.origin;
    }
    // In development, connect directly to local server
    return 'http://localhost:3001';
};

export class Network {
    private static instance: Network;
    public socket: Socket;
    private callbacks: Record<string, Function> = {};
    private lastGameStartData: any = null;
    
    // Latency tracking
    private pingStartTime = 0;
    public latency = 0;
    private pingInterval: ReturnType<typeof setInterval> | null = null;

    private constructor() {
        this.socket = io(getServerUrl());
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
            this.startPingInterval();
        });
        
        this.socket.on('disconnect', () => {
            this.stopPingInterval();
        });
        
        this.socket.on('pong_response', () => {
            this.latency = Date.now() - this.pingStartTime;
        });

        this.socket.on('room_state', (state: any) => {
            if (this.callbacks.onRoomState) this.callbacks.onRoomState(state);
        });

        this.socket.on('game_start', (data: any) => {
            console.log("Network received game_start", data);
            this.lastGameStartData = data;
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

        this.socket.on('jelly_damaged', (data: any) => {
            if (this.callbacks.onJellyDamaged) this.callbacks.onJellyDamaged(data);
        });

        this.socket.on('jelly_death', (data: any) => {
            if (this.callbacks.onJellyDeath) this.callbacks.onJellyDeath(data);
        });

        this.socket.on('jelly_respawn', (data: any) => {
            if (this.callbacks.onJellyRespawn) this.callbacks.onJellyRespawn(data);
        });

        this.socket.on('combat_animation', (data: any) => {
            if (this.callbacks.onCombatAnimation) this.callbacks.onCombatAnimation(data);
        });

        this.socket.on('pvp_damage', (data: any) => {
            if (this.callbacks.onPvPDamage) this.callbacks.onPvPDamage(data);
        });

        this.socket.on('monster_targeting', (data: any) => {
            if (this.callbacks.onMonsterTargeting) this.callbacks.onMonsterTargeting(data);
        });
    }

    public setCallbacks(callbacks: Record<string, Function>) {
        this.callbacks = { ...this.callbacks, ...callbacks };

        // Replay buffered events if listener is now set
        if (this.callbacks.onGameStart && this.lastGameStartData) {
            console.log("Replaying buffered game_start event");
            this.callbacks.onGameStart(this.lastGameStartData);
        }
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

    sendPvPDamage(data: any) {
        this.socket.emit('pvp_damage', data);
    }

    sendCombatAnimation(data: any) {
        this.socket.emit('combat_animation', data);
    }
    
    private startPingInterval() {
        this.stopPingInterval();
        this.pingInterval = setInterval(() => {
            this.pingStartTime = Date.now();
            this.socket.emit('ping_request');
        }, 1000); // Ping every second
    }
    
    private stopPingInterval() {
        if (this.pingInterval) {
            clearInterval(this.pingInterval);
            this.pingInterval = null;
        }
    }
    
    public getLatency(): number {
        return this.latency;
    }
}
