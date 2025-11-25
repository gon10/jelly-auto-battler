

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
    hp: number;
    maxHp: number;
    isDead: boolean;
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
    // Velocity for client-side prediction
    velocityX?: number;
    velocityZ?: number;
    // Current target info for prediction
    currentTargetId?: string;
    currentTargetX?: number;
    currentTargetZ?: number;
    // Previous position for delta detection
    lastSentX?: number;
    lastSentZ?: number;
    lastSentState?: string;
}

const RESOURCE_SPAWNS: Array<{ type: ResourceType; count: number; hp: number; respawnDelay: number; }> = [
    { type: ResourceType.Gold, count: 8, hp: 120, respawnDelay: 45 },
    { type: ResourceType.Wood, count: 15, hp: 160, respawnDelay: 30 },
    { type: ResourceType.Crystal, count: 8, hp: 200, respawnDelay: 60 },
];

const RESOURCE_REWARD = 10;
const SNAPSHOT_INTERVAL = 0.05; // Seconds - 20Hz for smooth movement
const ENTITY_RELEVANCE_RADIUS = 120;
const FULL_SNAPSHOT_INTERVAL = 0.5; // Send full snapshot every 500ms for reliability
const DELTA_POSITION_THRESHOLD = 0.1; // Only send if moved more than this

const MONSTER_STATS: Record<MonsterTier, { hp: number; damage: number; speed: number; attackRange: number; attackSpeed: number; aggroRange: number; xp: number; elementalType: ElementalType; }> = {
    [MonsterTier.Tier1_Spider]: { hp: 60, damage: 12, speed: 2.5, attackRange: 2, attackSpeed: 1.5, aggroRange: 9, xp: 20, elementalType: ElementalType.Grass },
    [MonsterTier.Tier1_Goblin]: { hp: 55, damage: 15, speed: 3.5, attackRange: 2, attackSpeed: 1.2, aggroRange: 9, xp: 25, elementalType: ElementalType.Normal },
    [MonsterTier.Tier2_Wolf]: { hp: 140, damage: 25, speed: 5, attackRange: 2, attackSpeed: 1.0, aggroRange: 15, xp: 45, elementalType: ElementalType.Normal },
    [MonsterTier.Tier2_Skeleton]: { hp: 110, damage: 35, speed: 3, attackRange: 2, attackSpeed: 1.4, aggroRange: 14, xp: 55, elementalType: ElementalType.Electric },
    [MonsterTier.Tier3_Bear]: { hp: 420, damage: 55, speed: 1.8, attackRange: 2.5, attackSpeed: 1.8, aggroRange: 16, xp: 120, elementalType: ElementalType.Rock },
    [MonsterTier.Tier3_Orc]: { hp: 360, damage: 60, speed: 2.4, attackRange: 2.5, attackSpeed: 1.6, aggroRange: 16, xp: 140, elementalType: ElementalType.Grass },
    [MonsterTier.Tier4_Archer]: { hp: 120, damage: 40, speed: 3, attackRange: 12, attackSpeed: 1.2, aggroRange: 22, xp: 160, elementalType: ElementalType.Fire },
    [MonsterTier.Tier4_Mage]: { hp: 110, damage: 65, speed: 2.5, attackRange: 10, attackSpeed: 1.4, aggroRange: 22, xp: 200, elementalType: ElementalType.Psychic },
    [MonsterTier.Boss_Golem]: { hp: 3200, damage: 120, speed: 1.5, attackRange: 3.5, attackSpeed: 2.5, aggroRange: 25, xp: 2000, elementalType: ElementalType.Rock },
    [MonsterTier.Boss_Dragon]: { hp: 5200, damage: 180, speed: 3.0, attackRange: 5, attackSpeed: 2.0, aggroRange: 28, xp: 3500, elementalType: ElementalType.Fire },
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
    private fullSnapshotAccumulator = 0;
    private tickHandle?: NodeJS.Timeout;
    private entityCounter = 0;
    private lastTargetingState: Map<string, string> = new Map(); // monsterId -> targetId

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

        socket.on('ping_request', () => {
            socket.emit('pong_response');
        });

        socket.on('player_action', (action: PlayerAction) => {
            this.handlePlayerAction(socket.id, action);
        });

        socket.on('pvp_damage', (data: any) => {
            // Relay PvP damage to the target player
            // data: { targetJellyId: string, damage: number, attackerId: string }
            if (!data?.targetJellyId) return;
            
            // Parse target player ID from jelly ID (format: "playerId_jelly_index")
            const parts = data.targetJellyId.split('_jelly_');
            if (parts.length !== 2) return;
            
            const targetPlayerId = parts[0];
            const targetSocket = this.sockets.get(targetPlayerId);
            
            if (targetSocket) {
                targetSocket.emit('pvp_damage', data);
            }
        });

        socket.on('combat_animation', (data: any) => {
            // Relay combat animations (attacks, abilities) to all other players
            // This allows remote players to see attack/ability visual effects
            if (!data) return;
            socket.to(this.roomId).emit('combat_animation', data);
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
        this.fullSnapshotAccumulator += delta;
        
        if (this.snapshotAccumulator >= SNAPSHOT_INTERVAL) {
            this.snapshotAccumulator = 0;
            const forceFullSnapshot = this.fullSnapshotAccumulator >= FULL_SNAPSHOT_INTERVAL;
            if (forceFullSnapshot) {
                this.fullSnapshotAccumulator = 0;
            }
            this.broadcastWorldSnapshots(forceFullSnapshot);
        }
    }

    private createZones() {
        // =============================================================
        // METIN2-INSPIRED MAP LAYOUT
        // - Player spawns at radius 95
        // - Outer ring (60-75): Tier1 starter zones (safe gap from spawn)
        // - Mid ring (40-55): Tier2 transition zones
        // - Inner ring (20-35): Tier3 dangerous zones
        // - Core (0-18): Tier4 elite zone
        // - Corners: Hidden boss arenas
        // =============================================================

        const sectors = 5;
        
        // OUTER RING - Starter zones (Tier 1)
        // Center at radius 65 with radius 12 = monsters spawn 53-77
        // Player spawns at 95, aggro range 18, so safe distance needed is 95-18 = 77
        // This gives players a safe spawn with monsters visible but not aggroing
        for (let i = 0; i < sectors; i++) {
            const angle = (i / sectors) * Math.PI * 2 - Math.PI / 2; // Start from North
            const spawnX = Math.cos(angle) * 65;
            const spawnZ = Math.sin(angle) * 65;
            
            // Alternate between spiders and goblins for variety
            const tier = i % 2 === 0 ? MonsterTier.Tier1_Spider : MonsterTier.Tier1_Goblin;
            this.zones.push({ 
                id: `starter_${i}`, 
                tier: tier, 
                centerX: spawnX, 
                centerZ: spawnZ, 
                radius: 12, 
                count: 6, 
                spawnInterval: 8, 
                packSize: 2, 
                lastSpawn: 0 
            });
        }

        // MID RING - Transition zones (Tier 2) between starter and danger zones
        for (let i = 0; i < sectors; i++) {
            const angle = (i / sectors) * Math.PI * 2 + Math.PI / sectors; // Offset between spawns
            const midX = Math.cos(angle) * 45;
            const midZ = Math.sin(angle) * 45;
            
            // Wolves and Skeletons in mid ring
            this.zones.push({ 
                id: `wolf_${i}`, 
                tier: MonsterTier.Tier2_Wolf, 
                centerX: midX, 
                centerZ: midZ, 
                radius: 12, 
                count: 4, 
                spawnInterval: 12, 
                packSize: 2, 
                lastSpawn: 0 
            });
            
            // Skeletons slightly closer to center
            this.zones.push({ 
                id: `skeleton_${i}`, 
                tier: MonsterTier.Tier2_Skeleton, 
                centerX: midX * 0.8, 
                centerZ: midZ * 0.8, 
                radius: 10, 
                count: 3, 
                spawnInterval: 12, 
                packSize: 2, 
                lastSpawn: 0 
            });
        }

        // INNER RING - Dangerous zones (Tier 3) 
        for (let i = 0; i < 4; i++) {
            const angle = (i / 4) * Math.PI * 2 + Math.PI / 4; // 4 zones at 45° offsets
            const innerX = Math.cos(angle) * 32;
            const innerZ = Math.sin(angle) * 32;
            
            // Alternate bears and orcs
            const tier = i % 2 === 0 ? MonsterTier.Tier3_Bear : MonsterTier.Tier3_Orc;
            this.zones.push({ 
                id: `tier3_${i}`, 
                tier: tier, 
                centerX: innerX, 
                centerZ: innerZ, 
                radius: 12, 
                count: 2, 
                spawnInterval: 18, 
                packSize: 1, 
                lastSpawn: 0 
            });
        }

        // CORE - Elite zone (Tier 4) at map center
        this.zones.push({ 
            id: 'core-mage', 
            tier: MonsterTier.Tier4_Mage, 
            centerX: 0, 
            centerZ: 0, 
            radius: 15, 
            count: 3, 
            spawnInterval: 25, 
            packSize: 1, 
            lastSpawn: 0 
        });
        
        this.zones.push({ 
            id: 'core-archer', 
            tier: MonsterTier.Tier4_Archer, 
            centerX: 0, 
            centerZ: 0, 
            radius: 18, 
            count: 2, 
            spawnInterval: 25, 
            packSize: 1, 
            lastSpawn: 0 
        });

        // CORNER BOSS ARENAS - Hidden bosses discovered by exploration
        // Far corners of the map, away from normal paths
        this.zones.push({ 
            id: 'boss-golem', 
            tier: MonsterTier.Boss_Golem, 
            centerX: 90, 
            centerZ: 90, 
            radius: 10, 
            count: 1, 
            spawnInterval: 120, 
            packSize: 1, 
            lastSpawn: 0 
        });
        
        this.zones.push({ 
            id: 'boss-dragon', 
            tier: MonsterTier.Boss_Dragon, 
            centerX: -90, 
            centerZ: -90, 
            radius: 10, 
            count: 1, 
            spawnInterval: 180, 
            packSize: 1, 
            lastSpawn: 0 
        });
    }

    private spawnInitialResources() {
        // METIN2-INSPIRED RESOURCE DISTRIBUTION
        // Wood: Near spawn points but inside safe zone (easy, safe access)
        // Gold: Mid-range areas (moderate risk)
        // Crystal: Near dangerous zones and bosses (high risk/reward)
        
        const sectors = 5;
        
        // WOOD - Between spawn (95) and starter monsters (65), so around 80-90
        for (let i = 0; i < sectors; i++) {
            const angle = (i / sectors) * Math.PI * 2 - Math.PI / 2;
            for (let j = 0; j < 3; j++) {
                const offset = (j - 1) * 0.3;
                const dist = 82 + Math.random() * 10; // Safe zone between spawn and monsters
                const x = Math.cos(angle + offset) * dist;
                const z = Math.sin(angle + offset) * dist;
                this.spawnResourceNodeAt(ResourceType.Wood, 160, 30, x, z);
            }
        }
        
        // GOLD - Mid-range scattered (between Tier1 and Tier2 zones, around 50-60)
        for (let i = 0; i < 8; i++) {
            const angle = (i / 8) * Math.PI * 2;
            const dist = 52 + Math.random() * 12;
            const x = Math.cos(angle) * dist;
            const z = Math.sin(angle) * dist;
            this.spawnResourceNodeAt(ResourceType.Gold, 120, 45, x, z);
        }
        
        // CRYSTAL - Near dangerous zones and boss corners (high risk/reward)
        // Near core (radius 15-25)
        for (let i = 0; i < 4; i++) {
            const angle = (i / 4) * Math.PI * 2;
            const dist = 18 + Math.random() * 8;
            const x = Math.cos(angle) * dist;
            const z = Math.sin(angle) * dist;
            this.spawnResourceNodeAt(ResourceType.Crystal, 200, 60, x, z);
        }
        
        // Near boss corners
        this.spawnResourceNodeAt(ResourceType.Crystal, 200, 60, 75, 75);
        this.spawnResourceNodeAt(ResourceType.Crystal, 200, 60, 80, 70);
        this.spawnResourceNodeAt(ResourceType.Crystal, 200, 60, -75, -75);
        this.spawnResourceNodeAt(ResourceType.Crystal, 200, 60, -70, -80);
    }

    private spawnResourceNodeAt(type: ResourceType, hp: number, respawnDelay: number, x: number, z: number) {
        const entity: WorldEntityInternal = {
            id: this.generateEntityId('resource', type),
            kind: 'resource',
            type,
            x,
            z,
            hp,
            maxHp: hp,
            respawnDelay
        };
        this.worldEntities.set(entity.id, entity);
    }

    private populateZonesImmediately() {
        this.zones.forEach(zone => {
            while (this.countMonstersInZone(zone.id) < zone.count) {
                this.spawnMonsterPack(zone);
            }
        });
    }

    private spawnResourceNode(type: ResourceType, hp: number, respawnDelay: number) {
        // Random respawn location based on resource type (Metin2-style distribution)
        let dist: number;
        
        if (type === ResourceType.Wood) {
            dist = 65 + Math.random() * 25; // Outer ring (safe)
        } else if (type === ResourceType.Gold) {
            dist = 40 + Math.random() * 25; // Mid ring (moderate)
        } else {
            dist = 15 + Math.random() * 20; // Inner/core (dangerous)
        }
        
        const angle = Math.random() * Math.PI * 2;
        const x = Math.cos(angle) * dist;
        const z = Math.sin(angle) * dist;
        
        this.spawnResourceNodeAt(type, hp, respawnDelay, x, z);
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
                entity.velocityX = 0;
                entity.velocityZ = 0;
                entity.currentTargetId = undefined;
                entity.currentTargetX = undefined;
                entity.currentTargetZ = undefined;
                return;
            }

            const dx = target.x - entity.x;
            const dz = target.z - entity.z;
            const distSq = dx * dx + dz * dz;
            const aggroRange = entity.aggroRange || 0;
            if (distSq > aggroRange * aggroRange) {
                entity.state = 'idle';
                entity.velocityX = 0;
                entity.velocityZ = 0;
                entity.currentTargetId = undefined;
                entity.currentTargetX = undefined;
                entity.currentTargetZ = undefined;
                return;
            }

            // Track target changes for client prediction
            const previousTargetId = this.lastTargetingState.get(entity.id);
            if (previousTargetId !== target.id) {
                this.lastTargetingState.set(entity.id, target.id);
                // Emit targeting event for client-side attack prediction
                this.emitMonsterTargeting(entity, target);
            }

            // Store current target info for client extrapolation
            entity.currentTargetId = target.id;
            entity.currentTargetX = target.x;
            entity.currentTargetZ = target.z;

            const dist = Math.sqrt(distSq);
            if (dist > (entity.attackRange || 1.5)) {
                const dirX = dx / (dist || 1);
                const dirZ = dz / (dist || 1);
                const speed = entity.speed || 1;
                
                // Calculate and store velocity BEFORE applying movement
                entity.velocityX = dirX * speed;
                entity.velocityZ = dirZ * speed;
                
                // Apply movement
                entity.x += entity.velocityX * delta;
                entity.z += entity.velocityZ * delta;
                entity.state = 'moving';
            } else if ((entity.attackCooldown || 0) <= 0) {
                entity.attackCooldown = entity.attackSpeed || 1.5;
                entity.state = 'attacking';
                entity.velocityX = 0;
                entity.velocityZ = 0;
                this.emitMonsterAttack(entity, target);
            } else {
                entity.state = 'idle';
                entity.velocityX = 0;
                entity.velocityZ = 0;
            }
        });
    }

    private emitMonsterTargeting(entity: WorldEntityInternal, target: JellyState) {
        // Broadcast to all players that this monster is now targeting someone
        // This allows clients to predict incoming attacks
        const payload = {
            monsterId: entity.id,
            targetId: target.id,
            targetOwnerId: target.ownerId,
            monsterX: entity.x,
            monsterZ: entity.z,
            targetX: target.x,
            targetZ: target.z
        };
        this.players.forEach(player => {
            const socket = this.sockets.get(player.id);
            socket?.emit('monster_targeting', payload);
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

    private broadcastWorldSnapshots(forceFullSnapshot: boolean = false) {
        const timestamp = Date.now();
        const allEntities = Array.from(this.worldEntities.values());
        
        // Determine which entities have changed (delta compression)
        const changedEntities: WorldEntity[] = [];
        
        for (const entity of allEntities) {
            const posChanged = entity.lastSentX === undefined ||
                Math.abs(entity.x - entity.lastSentX) > DELTA_POSITION_THRESHOLD ||
                Math.abs(entity.z - entity.lastSentZ!) > DELTA_POSITION_THRESHOLD;
            const stateChanged = entity.lastSentState !== entity.state;
            const hpChanged = entity.hp !== entity.maxHp; // Always send if damaged
            
            if (forceFullSnapshot || posChanged || stateChanged || hpChanged) {
                changedEntities.push(this.serializeEntity(entity));
                // Update last sent values
                entity.lastSentX = entity.x;
                entity.lastSentZ = entity.z;
                entity.lastSentState = entity.state;
            }
        }
        
        // Only broadcast if there are changes (or forced full snapshot)
        if (changedEntities.length === 0 && !forceFullSnapshot) return;
        
        const payload = {
            timestamp,
            entities: changedEntities,
            fullSnapshot: forceFullSnapshot,
            // Include total entity count so client knows if entities were removed
            totalEntityCount: allEntities.length
        };
        
        this.players.forEach(player => {
            const socket = this.sockets.get(player.id);
            if (!socket) return;
            socket.emit('world_snapshot', payload);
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
            state: entity.state,
            // Include velocity for client-side prediction
            velocityX: entity.velocityX || 0,
            velocityZ: entity.velocityZ || 0,
            // Include target info for extrapolation
            targetId: entity.currentTargetId,
            targetX: entity.currentTargetX,
            targetZ: entity.currentTargetZ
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

    private trackJellyState(update: any) {
        if (!update?.id) return;
        const ownerId = update.id.split('_jelly_')[0];
        if (!ownerId) return;
        this.jellyStates.set(update.id, { 
            id: update.id, 
            ownerId, 
            x: update.x, 
            z: update.z,
            hp: update.hp ?? 100,
            maxHp: update.maxHp ?? 100,
            isDead: update.isDead ?? false
        });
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
            // Skip dead jellies - they can't be attacked
            if (state.isDead || state.hp <= 0) return;
            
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
