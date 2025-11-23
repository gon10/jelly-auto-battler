
import React from 'react';
import { JellyStats } from '../App';
import { JellyRole, JellyInitialStats, ElementalType } from '../game/types';

interface JellySelectorProps {
    jellies: JellyInitialStats[];
    jellyStats: Record<number, JellyStats>;
    selectedIds: number[];
    onSelect: (id: number | 'all') => void;
}

const typeBgColors: { [key in ElementalType]: string } = {
    [ElementalType.Fire]: 'bg-red-700',
    [ElementalType.Water]: 'bg-blue-700',
    [ElementalType.Grass]: 'bg-green-700',
    [ElementalType.Electric]: 'bg-yellow-600',
    [ElementalType.Rock]: 'bg-stone-600',
    [ElementalType.Psychic]: 'bg-purple-700',
    [ElementalType.Normal]: 'bg-gray-600',
};

const JellyButton: React.FC<{
    jellyInfo: JellyInitialStats;
    currentStats: JellyStats;
    isSelected: boolean;
    onClick: () => void;
}> = ({ jellyInfo, currentStats, isSelected, onClick }) => {
    const isAlive = currentStats ? currentStats.hp > 0 : jellyInfo.hp > 0;
    const hp = currentStats?.hp ?? jellyInfo.hp;
    const maxHp = currentStats?.maxHp ?? jellyInfo.maxHp;
    const mana = currentStats?.mana ?? 0;
    const maxMana = currentStats?.maxMana ?? 100;
    
    const hpPercentage = maxHp > 0 ? (hp / maxHp) * 100 : 0;
    const manaPercentage = maxMana > 0 ? (mana / maxMana) * 100 : 0;
    
    return (
        <div 
            className={`relative w-20 h-24 rounded-lg border-2 p-1 flex flex-col items-center justify-between cursor-pointer transition-all duration-200 bg-gray-800 bg-opacity-70 backdrop-blur-sm
                ${isSelected ? 'border-yellow-400 scale-110' : 'border-gray-600'}
                ${!isAlive ? 'opacity-50 grayscale' : 'hover:border-gray-400'}
            `}
            onClick={isAlive ? onClick : undefined}
        >
            <div className="flex flex-col items-center">
                <div className={`w-10 h-10 rounded-full border-2 border-white/30 ${typeBgColors[jellyInfo.type || ElementalType.Normal]} flex items-center justify-center`}>
                    <span className="text-[10px] font-bold text-white uppercase">{jellyInfo.type ? jellyInfo.type.substring(0,2) : '??'}</span>
                </div>
                <span className="text-white font-bold text-xs mt-1">
                    {JellyRole[jellyInfo.role]}
                </span>
            </div>

            <div className="w-full flex flex-col gap-0.5 px-1 pb-1">
                 <div className="h-[6px] bg-gray-900 rounded-full overflow-hidden border border-black">
                    <div 
                        className="bg-red-500 h-full transition-all duration-300"
                        style={{ width: `${hpPercentage}%` }}
                    />
                </div>
                <div className="h-[6px] bg-gray-900 rounded-full overflow-hidden border border-black">
                    <div 
                        className="bg-blue-500 h-full transition-all duration-300"
                        style={{ width: `${manaPercentage}%` }}
                    />
                </div>
            </div>
            
            <div className="absolute -top-2 -left-2 bg-gray-900 text-white text-xs font-bold w-5 h-5 rounded-full flex items-center justify-center border-2 border-gray-600">
                {jellyInfo.id + 1}
            </div>
        </div>
    );
};

const JellySelector: React.FC<JellySelectorProps> = ({ jellies, jellyStats, selectedIds, onSelect }) => {
    const livingJelliesCount = jellies.filter(j => (jellyStats[j.id] ? jellyStats[j.id].hp > 0 : j.hp > 0)).length;
    
    return (
        <div className="flex flex-col gap-2">
             <div 
                className={`relative w-20 h-10 rounded-lg border-2 p-1 flex items-center justify-center cursor-pointer transition-all duration-200 bg-gray-800 bg-opacity-70 backdrop-blur-sm
                ${selectedIds.length === livingJelliesCount && livingJelliesCount > 0 ? 'border-yellow-400' : 'border-gray-600 hover:border-gray-400'}
                `}
                onClick={() => onSelect('all')}
            >
                <span className="text-white font-bold text-sm">ALL</span>
            </div>
            {jellies.map(jellyInfo => (
                <JellyButton 
                    key={jellyInfo.id}
                    jellyInfo={jellyInfo}
                    currentStats={jellyStats[jellyInfo.id]}
                    isSelected={selectedIds.includes(jellyInfo.id)}
                    onClick={() => onSelect(jellyInfo.id)}
                />
            ))}
        </div>
    );
};

export default JellySelector;
