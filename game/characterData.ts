
import { CharacterConfig, ElementalType, JellyRole } from "./types";

export const CHARACTER_POOL: CharacterConfig[] = [
    {
        id: 'char_fire',
        name: 'Ignis',
        type: ElementalType.Fire,
        role: JellyRole.Mage,
        description: 'Burst Mage. Meteor Swarm evolves into Cataclysm.',
        abilityName: 'Meteor Swarm',
        baseHp: 120,
        baseMana: 100,
        baseDamage: 15,
        color: 0xe53935 // Red
    },
    {
        id: 'char_water',
        name: 'Marina',
        type: ElementalType.Water,
        role: JellyRole.Tank,
        description: 'Support Tank. Tsunami evolves into Global Flood.',
        abilityName: 'Tidal Wave',
        baseHp: 180,
        baseMana: 90,
        baseDamage: 8,
        color: 0x0288d1 // Blue
    },
    {
        id: 'char_grass',
        name: 'Leafy',
        type: ElementalType.Grass,
        role: JellyRole.Warrior,
        description: 'Brawler. Razor Storm evolves into Nature\'s Wrath.',
        abilityName: 'Razor Storm',
        baseHp: 150,
        baseMana: 80,
        baseDamage: 12,
        color: 0x43a047 // Green
    },
    {
        id: 'char_electric',
        name: 'Volt',
        type: ElementalType.Electric,
        role: JellyRole.Warrior,
        description: 'Assassin. Thunder God evolves into Zeus Fury.',
        abilityName: 'Thunder God',
        baseHp: 110, 
        baseMana: 80,
        baseDamage: 18,
        color: 0xfdd835 // Yellow
    },
    {
        id: 'char_rock',
        name: 'Boulder',
        type: ElementalType.Rock,
        role: JellyRole.Tank,
        description: 'CC Tank. Earth Shatter evolves into Tectonic Shift.',
        abilityName: 'Earth Shatter',
        baseHp: 200,
        baseMana: 100,
        baseDamage: 10,
        color: 0x5d4037 // Brown/Grey
    },
    {
        id: 'char_psychic',
        name: 'Esper',
        type: ElementalType.Psychic,
        role: JellyRole.Mage,
        description: 'Sniper. Cosmic Beam evolves into Death Ray.',
        abilityName: 'Cosmic Beam',
        baseHp: 100,
        baseMana: 110,
        baseDamage: 16,
        color: 0x8e24aa // Purple
    }
];

// Type Effectiveness Matrix
export function getTypeEffectiveness(attacker: ElementalType, defender: ElementalType): number {
    if (attacker === defender) return 0.8; // Resist same type

    switch (attacker) {
        case ElementalType.Fire:
            if (defender === ElementalType.Grass) return 1.5;
            if (defender === ElementalType.Water) return 0.5;
            if (defender === ElementalType.Rock) return 0.5;
            break;
        case ElementalType.Water:
            if (defender === ElementalType.Fire) return 1.5;
            if (defender === ElementalType.Grass) return 0.5;
            if (defender === ElementalType.Rock) return 1.5;
            break;
        case ElementalType.Grass:
            if (defender === ElementalType.Water) return 1.5;
            if (defender === ElementalType.Fire) return 0.5;
            if (defender === ElementalType.Rock) return 1.5;
            break;
        case ElementalType.Electric:
            if (defender === ElementalType.Water) return 1.5;
            if (defender === ElementalType.Grass) return 0.5;
            if (defender === ElementalType.Rock) return 0.5; // Grounded
            break;
        case ElementalType.Rock:
            if (defender === ElementalType.Fire) return 1.5;
            if (defender === ElementalType.Electric) return 1.5;
            break;
        case ElementalType.Psychic:
            // Psychic strong against "Mystery" (Crystal)
            if (defender === ElementalType.Psychic) return 0.5;
            break;
    }
    return 1.0;
}
