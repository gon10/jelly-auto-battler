
import * as THREE from 'three';

export enum ResourceType {
  Gold = 'gold',
  Wood = 'wood',
  Crystal = 'crystal',
}

export enum TargetType {
  Resource = 'resource',
  Monster = 'monster',
}

export enum MonsterTier {
    // Tier 1 (Low)
    Tier1_Spider = 'spider',
    Tier1_Goblin = 'goblin',
    
    // Tier 2 (Mid)
    Tier2_Wolf = 'wolf',
    Tier2_Skeleton = 'skeleton',
    
    // Tier 3 (High)
    Tier3_Bear = 'bear',
    Tier3_Orc = 'orc',
    
    // Tier 4 (Ranged/Special)
    Tier4_Archer = 'archer',
    Tier4_Mage = 'mage',
    
    // Bosses
    Boss_Golem = 'golem',
    Boss_Dragon = 'dragon'
}

export enum JellyState {
  Idle,
  MovingToPoint,
  MovingToTarget,
  Farming,
  Fighting,
  Casting,
}

export enum JellyRole {
  Warrior,
  Tank,
  Mage,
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

export interface CharacterConfig {
    id: string;
    name: string;
    type: ElementalType;
    role: JellyRole;
    description: string;
    abilityName: string;
    baseHp: number;
    baseMana: number;
    baseDamage: number;
    color: number;
}

export interface Debuff {
  type: 'slow' | 'vulnerable' | 'burn' | 'stun';
  endTime: number;
}

export interface Target {
  id: number;
  type: TargetType;
  mesh: THREE.Object3D;
  resourceType?: ResourceType;
  elementalType?: ElementalType; 
  hp: number;
  maxHp: number;
  level: number;
  damage: number;
  attackRange: number;
  debuffs?: Debuff[];
  isDying?: boolean;
  subType?: string; // Use MonsterTier or specific ID
  name?: string; // Display Name
  hitColor: number;
  hitSound?: 'chop' | 'crystal_hit' | 'flesh_hit' | 'clink';
  xpValue: number;
}

export interface TargetScreenData extends Target {
    screenPosition: { x: number, y: number };
    isVisible: boolean;
}

export interface GameStats {
  gold: number;
  wood: number;
  crystal: number;
  xp: number;
  level: number;
  xpToNextLevel: number;
}

export interface InventoryItem {
    id: string;
    name: string;
    type: 'talisman';
    element: ElementalType;
    count: number;
    icon: string;
}

export interface JellyInitialStats {
    id: number;
    hp: number;
    maxHp: number;
    mana: number;
    maxMana: number;
    role: JellyRole;
    configId: string; 
    type: ElementalType;
    level: number;
    abilityLevel: number; // 1 = M, 2 = G, 3 = P
    abilityProgress: number; // 0-3
}

export interface UpdateCallbacks {
    onResourceGained: (type: ResourceType, amount: number) => void;
    onXPGained: (amount: number) => void;
    onLootDrop: (item: InventoryItem) => void;
    onJellyHpChange: (id: number, hp: number, maxHp: number) => void;
    onJellyManaChange: (id: number, mana: number, maxMana: number) => void;
    onJellyLevelChange: (id: number, level: number, abilityLvl: number, abilityProg: number) => void;
    onTargetsUpdate: (targets: TargetScreenData[]) => void;
    onTargetInfoUpdate: (target: Target | null) => void;
    onDamageDealt: (amount: number, screenPosition: {x: number, y: number}, type: 'player' | 'enemy' | 'heal', isCrit: boolean) => void;
    onJelliesInitialized: (initialStats: JellyInitialStats[]) => void;
    onSelectionChange: (selectedIds: number[]) => void;
}

// --- Multiplayer Types ---

export interface PlayerProfile {
    id: string;
    name: string;
    isReady: boolean;
    slotIndex: number; // 0-4
    team?: CharacterConfig[];
    stats: {
        kills: number;
        level: number;
    }
}

export interface MultiplayerRoom {
    roomId: string;
    players: PlayerProfile[];
    maxPlayers: number;
    status: 'waiting' | 'starting' | 'playing' | 'ended';
}
