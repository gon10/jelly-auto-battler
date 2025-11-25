export enum ResourceType {
    Gold = 'gold',
    Wood = 'wood',
    Crystal = 'crystal',
}

export enum MonsterTier {
    Tier1_Spider = 'spider',
    Tier1_Goblin = 'goblin',
    Tier2_Wolf = 'wolf',
    Tier2_Skeleton = 'skeleton',
    Tier3_Bear = 'bear',
    Tier3_Orc = 'orc',
    Tier4_Archer = 'archer',
    Tier4_Mage = 'mage',
    Boss_Golem = 'golem',
    Boss_Dragon = 'dragon',
}

export enum ElementalType {
    Fire = 'fire',
    Water = 'water',
    Grass = 'grass',
    Electric = 'electric',
    Rock = 'rock',
    Psychic = 'psychic',
    Normal = 'normal'
}

export interface ServerPlayer {
    id: string;
    socketId: string;
    name: string;
    isReady: boolean;
    slotIndex: number;
    team?: any[]; // Keep generic for relay
    stats: {
        kills: number;
        level: number;
    }
}

export interface MultiplayerRoom {
    roomId: string;
    players: ServerPlayer[];
    maxPlayers: number;
    status: 'waiting' | 'starting' | 'playing' | 'ended';
}

// Relay Messages
export interface PlayerUpdate {
    id: string;
    x: number;
    z: number;
    rotationY?: number;
    state: number; // Enum value
    targetX?: number;
    targetZ?: number;
    hp?: number;
    maxHp?: number;
    isDead?: boolean;
}

export type WorldEntityKind = 'resource' | 'monster';

export interface WorldEntity {
    id: string;
    kind: WorldEntityKind;
    type: ResourceType | MonsterTier;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    state?: 'idle' | 'moving' | 'attacking';
    // Velocity for client-side prediction/extrapolation
    velocityX?: number;
    velocityZ?: number;
    // Target info for attack prediction
    targetId?: string;
    targetX?: number;
    targetZ?: number;
}

export interface WorldSnapshot {
    timestamp: number;
    entities: WorldEntity[];
}

export type PlayerActionType = 'monster_damage' | 'resource_damage';

export interface PlayerAction {
    type: PlayerActionType;
    targetId: string;
    amount: number;
    element?: ElementalType;
}

export interface EntityUpdatePayload extends WorldEntity { }

export interface EntityRemovedPayload {
    id: string;
    kind: WorldEntityKind;
    type: ResourceType | MonsterTier;
    awardedTo?: string;
    resourceReward?: {
        type: ResourceType;
        amount: number;
    };
    xpReward?: number;
}

export interface MonsterAttackPayload {
    monsterId: string;
    jellyId: string;
    damage: number;
}
