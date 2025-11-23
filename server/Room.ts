

import { Server, Socket } from 'socket.io';
import {
    ServerPlayer,
    MultiplayerRoom,
    PlayerUpdate,
    ResourceType,
    MonsterTier,
    ElementalType,
    PlayerAction,
    WorldEntity,
    EntityRemovedPayload,
    MonsterAttackPayload
} from './types';

interface ZoneConfig {
    id: string;
    tier: MonsterTier;
    centerX: number;
    centerZ: number;
    radius: number;
    count: number;
    spawnInterval: number;
    packSize: number;
    lastSpawn: number;
}

interface JellyState {
    id: string;
    ownerId: string;
    x: number;
    z: number;
}

interface WorldEntityInternal extends WorldEntity {
    type: ResourceType | MonsterTier;
    speed?: number;
    damage?: number;
    attackRange?: number;
    aggroRange?: number;
    attackSpeed?: number;
    xpValue?: number;
    elementalType?: ElementalType;
    zoneId?: string;
    respawnDelay?: number;
    attackCooldown?: number;
}

const RESOURCE_SPAWNS: Array<{ type: ResourceType; count: number; hp: number; respawnDelay: number; }> = [
    { type: ResourceType.Gold, count: 8, hp: 120, respawnDelay: 45 },
    { type: ResourceType.Wood, count: 15, hp: 160, respawnDelay: 30 },
    { type: ResourceType.Crystal, count: 8, hp: 200, respawnDelay: 60 },
];

const RESOURCE_REWARD = 10;
const SNAPSHOT_INTERVAL = 0.2; // Seconds
const ENTITY_RELEVANCE_RADIUS = 120;

const MONSTER_STATS: Record<MonsterTier, { hp: number; damage: number; speed: number; attackRange: number; attackSpeed: number; aggroRange: number; xp: number; elementalType: ElementalType; }> = {
    [MonsterTier.Tier1_Spider]: { hp: 60, damage: 12, speed: 2.5, attackRange: 2, attackSpeed: 1.5, aggroRange: 18, xp: 20, elementalType: ElementalType.Grass },
    [MonsterTier.Tier1_Goblin]: { hp: 55, damage: 15, speed: 3.5, attackRange: 2, attackSpeed: 1.2, aggroRange: 18, xp: 25, elementalType: ElementalType.Normal },
    [MonsterTier.Tier2_Wolf]: { hp: 140, damage: 25, speed: 5, attackRange: 2, attackSpeed: 1.0, aggroRange: 30, xp: 45, elementalType: ElementalType.Normal },
    [MonsterTier.Tier2_Skeleton]: { hp: 110, damage: 35, speed: 3, attackRange: 2, attackSpeed: 1.4, aggroRange: 28, xp: 55, elementalType: ElementalType.Electric },
    [MonsterTier.Tier3_Bear]: { hp: 420, damage: 55, speed: 1.8, attackRange: 2.5, attackSpeed: 1.8, aggroRange: 32, xp: 120, elementalType: ElementalType.Rock },
    [MonsterTier.Tier3_Orc]: { hp: 360, damage: 60, speed: 2.4, attackRange: 2.5, attackSpeed: 1.6, aggroRange: 32, xp: 140, elementalType: ElementalType.Grass },
    [MonsterTier.Tier4_Archer]: { hp: 120, damage: 40, speed: 3, attackRange: 12, attackSpeed: 1.2, aggroRange: 45, xp: 160, elementalType: ElementalType.Fire },
    [MonsterTier.Tier4_Mage]: { hp: 110, damage: 65, speed: 2.5, attackRange: 10, attackSpeed: 1.4, aggroRange: 45, xp: 200, elementalType: ElementalType.Psychic },
    [MonsterTier.Boss_Golem]: { hp: 3200, damage: 120, speed: 1.5, attackRange: 3.5, attackSpeed: 2.5, aggroRange: 50, xp: 2000, elementalType: ElementalType.Rock },
    [MonsterTier.Boss_Dragon]: { hp: 5200, damage: 180, speed: 3.0, attackRange: 5, attackSpeed: 2.0, aggroRange: 55, xp: 3500, elementalType: ElementalType.Fire },
};

export class Room {
    private players: Map<string, ServerPlayer> = new Map();
    private sockets: Map<string, Socket> = new Map();
    private jellyStates: Map<string, JellyState> = new Map();
    private worldEntities: Map<string, WorldEntityInternal> = new Map();
    private zones: ZoneConfig[] = [];
    private status: 'waiting' | 'starting' | 'playing' | 'ended' = 'waiting';
    private maxPlayers = 5;

    private lastWorldUpdate = Date.now();
    private snapshotAccumulator = 0;
    private tickHandle?: NodeJS.Timeout;
    private entityCounter = 0;

    constructor(public roomId: string, private io: Server) { }

    addPlayer(socket: Socket, playerName: string): boolean {
        if (this.players.size >= this.maxPlayers) return false;

        const newPlayer: ServerPlayer = {
            id: socket.id,
            socketId: socket.id,
            name: playerName,
            isReady: false,
            slotIndex: this.getNextSlotIndex(),
            stats: { kills: 0, level: 1 }
        };

        this.players.set(socket.id, newPlayer);
        this.sockets.set(socket.id, socket);

        socket.on('player_update', (data: PlayerUpdate) => {
            this.trackJellyState(data);
            socket.to(this.roomId).emit('player_update', data);
        });

        socket.on('player_action', (action: PlayerAction) => {
            this.handlePlayerAction(socket.id, action);
        });

        this.broadcastRoomState();
        return true;
    }

    removePlayer(socketId: string) {
        this.players.delete(socketId);
        this.sockets.delete(socketId);
        this.removeJelliesForOwner(socketId);

        if (this.players.size === 0) {
            this.shutdownWorld();
        }

        this.broadcastRoomState();
    }

    setPlayerReady(socketId: string, team: any[]) {
        const player = this.players.get(socketId);
        if (player) {
            player.isReady = !player.isReady;
            player.team = team;
            this.broadcastRoomState();
            this.checkStartGame();
        }
    }

    private getNextSlotIndex(): number {
        const taken = new Set(Array.from(this.players.values()).map(p => p.slotIndex));
        for (let i = 0; i < 5; i++) {
            if (!taken.has(i)) return i;
        }
        return -1;
    }

    private checkStartGame() {
        if (this.players.size > 0 && Array.from(this.players.values()).every(p => p.isReady)) {
            this.startGame();
        }
    }

    private startGame() {
        if (this.status === 'playing') return;
        this.status = 'playing';

        const players = Array.from(this.players.values());
        const hostId = players[0]?.id;

        this.io.to(this.roomId).emit('game_start', {
            roomId: this.roomId,
            players,
            hostId
        });

        this.initWorld();
        this.startWorldLoop();
    }

    broadcastRoomState() {
        const roomState: MultiplayerRoom = {
            roomId: this.roomId,
            players: Array.from(this.players.values()),
            maxPlayers: this.maxPlayers,
            status: this.status
        };
        this.io.to(this.roomId).emit('room_state', roomState);
    }

    isFull() { return this.players.size >= this.maxPlayers; }
    hasStarted() { return this.status !== 'waiting'; }
    isEmpty() { return this.players.size === 0; }

    // --- World Management ----------------------------------------------------

    private initWorld() {
        this.worldEntities.clear();
        this.zones = [];
        this.entityCounter = 0;
        this.lastWorldUpdate = Date.now();
        this.snapshotAccumulator = 0;

        this.createZones();
        this.spawnInitialResources();
        this.populateZonesImmediately();
    }

    private shutdownWorld() {
        if (this.tickHandle) {
            clearInterval(this.tickHandle);
            this.tickHandle = undefined;
        }
        this.worldEntities.clear();
        this.zones = [];
        this.jellyStates.clear();
        this.status = 'waiting';
    }

    private startWorldLoop() {
        if (this.tickHandle) return;
        this.tickHandle = setInterval(() => this.tickWorld(), 50);
    }

    private tickWorld() {
        const now = Date.now();
        const delta = (now - this.lastWorldUpdate) / 1000;
        this.lastWorldUpdate = now;

        this.updateZones(delta);
        this.updateMonsters(delta);

        this.snapshotAccumulator += delta;
        if (this.snapshotAccumulator >= SNAPSHOT_INTERVAL) {
            this.snapshotAccumulator = 0;
            this.broadcastWorldSnapshots();
        }
    }

    private createZones() {
        this.zones.push({ id: 'core-spider', tier: MonsterTier.Tier1_Spider, centerX: 0, centerZ: 0, radius: 25, count: 8, spawnInterval: 6, packSize: 2, lastSpawn: 0 });
        this.zones.push({ id: 'core-goblin', tier: MonsterTier.Tier1_Goblin, centerX: 0, centerZ: 0, radius: 30, count: 8, spawnInterval: 6, packSize: 3, lastSpawn: 0 });

        const sectors = 5;
        for (let i = 0; i < sectors; i++) {
            const angle = (i / sectors) * Math.PI * 2;
            const distMid = 60;
            const distFar = 110;
            const midX = Math.cos(angle) * distMid;
            const midZ = Math.sin(angle) * distMid;
            const farX = Math.cos(angle) * distFar;
            const farZ = Math.sin(angle) * distFar;

            this.zones.push({ id: `wolf_${i}`, tier: MonsterTier.Tier2_Wolf, centerX: midX, centerZ: midZ, radius: 20, count: 4, spawnInterval: 10, packSize: 3, lastSpawn: 0 });
            this.zones.push({ id: `skeleton_${i}`, tier: MonsterTier.Tier2_Skeleton, centerX: midX + 10, centerZ: midZ + 10, radius: 20, count: 4, spawnInterval: 10, packSize: 4, lastSpawn: 0 });
            this.zones.push({ id: `bear_${i}`, tier: MonsterTier.Tier3_Bear, centerX: farX, centerZ: farZ, radius: 25, count: 2, spawnInterval: 15, packSize: 2, lastSpawn: 0 });
            this.zones.push({ id: `orc_${i}`, tier: MonsterTier.Tier3_Orc, centerX: farX - 10, centerZ: farZ + 10, radius: 25, count: 3, spawnInterval: 15, packSize: 2, lastSpawn: 0 });
            this.zones.push({ id: `mage_${i}`, tier: MonsterTier.Tier4_Mage, centerX: farX + 10, centerZ: farZ - 10, radius: 25, count: 2, spawnInterval: 18, packSize: 1, lastSpawn: 0 });
        }

        this.zones.push({ id: 'boss-golem', tier: MonsterTier.Boss_Golem, centerX: 80, centerZ: 80, radius: 12, count: 1, spawnInterval: 90, packSize: 1, lastSpawn: 0 });
        this.zones.push({ id: 'boss-dragon', tier: MonsterTier.Boss_Dragon, centerX: -80, centerZ: -80, radius: 12, count: 1, spawnInterval: 120, packSize: 1, lastSpawn: 0 });
    }

    private spawnInitialResources() {
        RESOURCE_SPAWNS.forEach(config => {
            for (let i = 0; i < config.count; i++) {
                this.spawnResourceNode(config.type, config.hp, config.respawnDelay);
            }
        });
    }

    private populateZonesImmediately() {
        this.zones.forEach(zone => {
            while (this.countMonstersInZone(zone.id) < zone.count) {
                this.spawnMonsterPack(zone);
            }
        });
    }

    private spawnResourceNode(type: ResourceType, hp: number, respawnDelay: number) {
        const dist = 30 + Math.random() * 60;
        const angle = Math.random() * Math.PI * 2;
        const entity: WorldEntityInternal = {
            id: this.generateEntityId('resource', type),
            kind: 'resource',
            type,
            x: Math.cos(angle) * dist,
            z: Math.sin(angle) * dist,
            hp,
            maxHp: hp,
            respawnDelay
        };
        this.worldEntities.set(entity.id, entity);
    }

    private spawnMonsterPack(zone: ZoneConfig) {
        const stats = MONSTER_STATS[zone.tier];
        if (!stats) return;

        for (let i = 0; i < zone.packSize; i++) {
            const angle = Math.random() * Math.PI * 2;
            const r = Math.random() * zone.radius;
            const ox = (Math.random() - 0.5) * 5;
            const oz = (Math.random() - 0.5) * 5;
            const x = zone.centerX + Math.cos(angle) * r + ox;
            const z = zone.centerZ + Math.sin(angle) * r + oz;

            const entity: WorldEntityInternal = {
                id: this.generateEntityId('monster', zone.tier),
                kind: 'monster',
                type: zone.tier,
                x,
                z,
                hp: stats.hp,
                maxHp: stats.hp,
                speed: stats.speed,
                damage: stats.damage,
                attackRange: stats.attackRange,
                aggroRange: stats.aggroRange,
                attackSpeed: stats.attackSpeed,
                xpValue: stats.xp,
                elementalType: stats.elementalType,
                zoneId: zone.id,
                attackCooldown: 0
            };

            this.worldEntities.set(entity.id, entity);
        }
    }

    private updateZones(delta: number) {
        this.zones.forEach(zone => {
            zone.lastSpawn += delta;
            const current = this.countMonstersInZone(zone.id);
            if (current < zone.count && zone.lastSpawn >= zone.spawnInterval) {
                zone.lastSpawn = 0;
                this.spawnMonsterPack(zone);
            }
        });
    }

    private updateMonsters(delta: number) {
        const jellyStates = Array.from(this.jellyStates.values());
        if (jellyStates.length === 0) return;

        this.worldEntities.forEach(entity => {
            if (entity.kind !== 'monster') return;
            entity.attackCooldown = Math.max(0, (entity.attackCooldown || 0) - delta);

            const target = this.findClosestJelly(entity, jellyStates);
            if (!target) {
                entity.state = 'idle';
                return;
            }

            const dx = target.x - entity.x;
            const dz = target.z - entity.z;
            const distSq = dx * dx + dz * dz;
            const aggroRange = entity.aggroRange || 0;
            if (distSq > aggroRange * aggroRange) {
                entity.state = 'idle';
                return;
            }

            const dist = Math.sqrt(distSq);
            if (dist > (entity.attackRange || 1.5)) {
                const dirX = dx / (dist || 1);
                const dirZ = dz / (dist || 1);
                const speed = entity.speed || 1;
                entity.x += dirX * speed * delta;
                entity.z += dirZ * speed * delta;
                entity.state = 'moving';
            } else if ((entity.attackCooldown || 0) <= 0) {
                entity.attackCooldown = entity.attackSpeed || 1.5;
                entity.state = 'attacking';
                this.emitMonsterAttack(entity, target);
            } else {
                entity.state = 'idle';
            }
        });
    }

    private emitMonsterAttack(entity: WorldEntityInternal, target: JellyState) {
        const payload: MonsterAttackPayload = {
            monsterId: entity.id,
            jellyId: target.id,
            damage: entity.damage || 0
        };
        const socket = this.sockets.get(target.ownerId);
        socket?.emit('monster_attack', payload);
    }

    private broadcastWorldSnapshots() {
        const timestamp = Date.now();
        this.players.forEach(player => {
            const socket = this.sockets.get(player.id);
            if (!socket) return;
            const entities = this.getEntitiesRelevantToPlayer(player.id).map(e => this.serializeEntity(e));
            socket.emit('world_snapshot', { timestamp, entities });
        });
    }

    private getEntitiesRelevantToPlayer(playerId: string): WorldEntityInternal[] {
        const jellies = this.getJelliesForPlayer(playerId);
        if (jellies.length === 0) {
            // Early game fallback: send nearby core resources/monsters
            return Array.from(this.worldEntities.values()).filter(e => Math.hypot(e.x, e.z) < 80);
        }

        return Array.from(this.worldEntities.values()).filter(entity =>
            jellies.some(j => this.distanceSq(entity.x, entity.z, j.x, j.z) <= ENTITY_RELEVANCE_RADIUS * ENTITY_RELEVANCE_RADIUS)
        );
    }

    private serializeEntity(entity: WorldEntityInternal): WorldEntity {
        return {
            id: entity.id,
            kind: entity.kind,
            type: entity.type,
            x: entity.x,
            z: entity.z,
            hp: entity.hp,
            maxHp: entity.maxHp,
            state: entity.state
        };
    }

    // --- Player Actions ------------------------------------------------------

    private handlePlayerAction(sourceId: string, action: PlayerAction) {
        const entity = this.worldEntities.get(action.targetId);
        if (!entity) return;

        if (action.type === 'monster_damage' && entity.kind !== 'monster') return;
        if (action.type === 'resource_damage' && entity.kind !== 'resource') return;

        this.applyDamageToEntity(entity, action.amount, sourceId);
    }

    private applyDamageToEntity(entity: WorldEntityInternal, amount: number, sourceId: string) {
        entity.hp = Math.max(0, entity.hp - amount);

        if (entity.hp <= 0) {
            this.handleEntityDeath(entity, sourceId);
        } else {
            this.broadcastEntityUpdate(entity);
        }
    }

    private handleEntityDeath(entity: WorldEntityInternal, sourceId: string) {
        this.worldEntities.delete(entity.id);

        const payload: EntityRemovedPayload = {
            id: entity.id,
            kind: entity.kind,
            type: entity.type,
            awardedTo: sourceId
        };

        if (entity.kind === 'resource') {
            payload.resourceReward = { type: entity.type as ResourceType, amount: RESOURCE_REWARD };
            const stats = RESOURCE_SPAWNS.find(r => r.type === entity.type);
            const respawnDelay = (stats?.respawnDelay || 30) * 1000;
            setTimeout(() => this.spawnResourceNode(entity.type as ResourceType, entity.maxHp, stats?.respawnDelay || 30), respawnDelay).unref?.();
        } else {
            payload.xpReward = entity.xpValue || 0;
            // Bosses drop extra resources
            if (entity.type === MonsterTier.Boss_Dragon || entity.type === MonsterTier.Boss_Golem) {
                payload.resourceReward = { type: ResourceType.Crystal, amount: RESOURCE_REWARD * 2 };
            }
        }

        this.broadcastEntityRemoval(entity, payload);
    }

    private broadcastEntityUpdate(entity: WorldEntityInternal) {
        const payload = this.serializeEntity(entity);
        this.players.forEach(player => {
            if (!this.isEntityRelevantToPlayer(entity, player.id)) return;
            this.sockets.get(player.id)?.emit('entity_update', payload);
        });
    }

    private broadcastEntityRemoval(entity: WorldEntityInternal, payload: EntityRemovedPayload) {
        this.players.forEach(player => {
            if (!this.isEntityRelevantToPlayer(entity, player.id)) return;
            this.sockets.get(player.id)?.emit('entity_removed', payload);
        });
    }

    private isEntityRelevantToPlayer(entity: WorldEntityInternal, playerId: string) {
        const jellies = this.getJelliesForPlayer(playerId);
        if (jellies.length === 0) return true;
        return jellies.some(j => this.distanceSq(entity.x, entity.z, j.x, j.z) <= ENTITY_RELEVANCE_RADIUS * ENTITY_RELEVANCE_RADIUS);
    }

    // --- Helpers -------------------------------------------------------------

    private trackJellyState(update: PlayerUpdate) {
        if (!update?.id) return;
        const ownerId = update.id.split('_jelly_')[0];
        if (!ownerId) return;
        this.jellyStates.set(update.id, { id: update.id, ownerId, x: update.x, z: update.z });
    }

    private removeJelliesForOwner(ownerId: string) {
        Array.from(this.jellyStates.entries()).forEach(([id, jelly]) => {
            if (jelly.ownerId === ownerId) {
                this.jellyStates.delete(id);
            }
        });
    }

    private getJelliesForPlayer(playerId: string): JellyState[] {
        return Array.from(this.jellyStates.values()).filter(state => state.ownerId === playerId);
    }

    private findClosestJelly(entity: WorldEntityInternal, states: JellyState[]): JellyState | null {
        let best: JellyState | null = null;
        let minDist = Number.MAX_VALUE;
        states.forEach(state => {
            const d = this.distanceSq(entity.x, entity.z, state.x, state.z);
            if (d < minDist) {
                minDist = d;
                best = state;
            }
        });
        return best;
    }

    private distanceSq(ax: number, az: number, bx: number, bz: number) {
        const dx = ax - bx;
        const dz = az - bz;
        return dx * dx + dz * dz;
    }

    private countMonstersInZone(zoneId: string) {
        let count = 0;
        this.worldEntities.forEach(entity => {
            if (entity.kind === 'monster' && entity.zoneId === zoneId) count++;
        });
        return count;
    }

    private generateEntityId(kind: 'resource' | 'monster', type: ResourceType | MonsterTier) {
        return `${kind}_${type}_${this.entityCounter++}`;
    }
}
