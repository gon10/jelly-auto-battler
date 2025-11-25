
import React, { useRef, useEffect, useState } from 'react';
import { Game } from './game/Game';
import { GameStats, ResourceType, TargetScreenData, JellyInitialStats, JellyRole, CharacterConfig, InventoryItem, ElementalType, Target } from './game/types';
import ResourcePanel from './components/ResourcePanel';
import XPBar from './components/XPBar';
import HPBar from './components/HPBar';
import ManaBar from './components/ManaBar';
import NotificationLog from './components/NotificationLog';
import JellySelector from './components/JellySelector';
import LobbyScreen from './components/LobbyScreen';
import TargetFrame from './components/TargetFrame';

interface DamageNumber {
    id: number;
    text: string;
    x: number;
    y: number;
    type: 'player' | 'enemy' | 'heal' | 'crit';
}

export interface Notification {
    id: number;
    message: string;
    type: 'resource' | 'xp' | 'loot' | 'system' | 'levelup';
}

export interface JellyStats {
    id: number;
    hp: number;
    maxHp: number;
    role: JellyRole;
    mana?: number;
    maxMana?: number;
    level?: number;
    abilityLevel?: number;
    abilityProgress?: number;
}

const ELEMENT_STYLES: Record<ElementalType, { bg: string, border: string, icon: string }> = {
    [ElementalType.Fire]: { bg: 'bg-red-900/60', border: 'border-red-500', icon: '🔥' },
    [ElementalType.Water]: { bg: 'bg-blue-900/60', border: 'border-cyan-400', icon: '💧' },
    [ElementalType.Grass]: { bg: 'bg-green-900/60', border: 'border-green-500', icon: '🌿' },
    [ElementalType.Electric]: { bg: 'bg-yellow-900/60', border: 'border-yellow-400', icon: '⚡' },
    [ElementalType.Rock]: { bg: 'bg-stone-700/60', border: 'border-stone-400', icon: '🪨' },
    [ElementalType.Psychic]: { bg: 'bg-purple-900/60', border: 'border-purple-400', icon: '🔮' },
    [ElementalType.Normal]: { bg: 'bg-gray-800/60', border: 'border-gray-400', icon: '⚪' },
};

const App: React.FC = () => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const gameRef = useRef<Game | null>(null);
    const [gameState, setGameState] = useState<'lobby' | 'playing'>('lobby');
    const [selectedTeam, setSelectedTeam] = useState<CharacterConfig[]>([]);
    const [isMultiplayer, setIsMultiplayer] = useState(false);

    const [stats, setStats] = useState<GameStats>({
        gold: 0,
        wood: 0,
        crystal: 0,
        xp: 0,
        level: 1,
        xpToNextLevel: 100,
    });

    const [inventory, setInventory] = useState<InventoryItem[]>([]);

    const [visibleTargets, setVisibleTargets] = useState<TargetScreenData[]>([]);
    const [targetInfo, setTargetInfo] = useState<Target | null>(null);
    const [damageNumbers, setDamageNumbers] = useState<DamageNumber[]>([]);
    const damageNumberId = useRef(0);

    const [notifications, setNotifications] = useState<Notification[]>([]);
    const notificationId = useRef(0);

    const [jellyStats, setJellyStats] = useState<Record<number, JellyStats>>({});
    const [allJellyInfo, setAllJellyInfo] = useState<JellyInitialStats[]>([]);
    const [selectedJellyIds, setSelectedJellyIds] = useState<number[]>([]);

    // Transmute State
    const [transmuteSource, setTransmuteSource] = useState<ElementalType | null>(null);
    const [transmuteTarget, setTransmuteTarget] = useState<ElementalType>(ElementalType.Fire);


    const addNotification = (message: string, type: Notification['type']) => {
        const id = notificationId.current++;
        setNotifications(prev => {
            const newNotifications = [...prev, { id, message, type }];
            if (newNotifications.length > 7) {
                return newNotifications.slice(newNotifications.length - 7);
            }
            return newNotifications;
        });
        setTimeout(() => {
            setNotifications(prev => prev.filter(n => n.id !== id));
        }, 5000);
    };

    const startGame = (team: CharacterConfig[], multiplayer: boolean) => {
        setSelectedTeam(team);
        setIsMultiplayer(multiplayer);
        setGameState('playing');
    };

    useEffect(() => {
        if (gameState === 'playing' && canvasRef.current && !gameRef.current) {
            const updateCallbacks = {
                onResourceGained: (type: ResourceType, amount: number) => {
                    setStats(prevStats => ({ ...prevStats, [type]: prevStats[type] + amount }));
                    addNotification(`+${amount} ${type}`, 'resource');
                },
                onXPGained: (amount: number) => {
                    setStats(prevStats => {
                        let newXp = prevStats.xp + amount;
                        let newLevel = prevStats.level;
                        let newXpToNextLevel = prevStats.xpToNextLevel;

                        addNotification(`+${amount} XP`, 'xp');

                        let leveledUp = false;
                        while (newXp >= newXpToNextLevel) {
                            newXp -= newXpToNextLevel;
                            newLevel++;
                            // Reduced curve: Previously * 1.5, now * 1.1 + 25
                            newXpToNextLevel = Math.floor(newXpToNextLevel * 1.1) + 25;
                            leveledUp = true;
                        }

                        if (leveledUp) {
                            addNotification(`Global Level Up! You are now level ${newLevel}!`, 'levelup');
                            gameRef.current?.audioManager.play('level_up');
                            // Also level up jellies
                            Object.values(gameRef.current['jellies'] || []).forEach((j: any) => {
                                j.setLevel(newLevel);
                            });
                        }

                        return { ...prevStats, xp: newXp, level: newLevel, xpToNextLevel: newXpToNextLevel };
                    });
                },
                onLootDrop: (item: InventoryItem) => {
                    setInventory(prev => {
                        const existing = prev.find(i => i.element === item.element);
                        if (existing) {
                            return prev.map(i => i.element === item.element ? { ...i, count: i.count + 1 } : i);
                        }
                        return [...prev, item];
                    });
                    addNotification(`Loot: ${item.name}!`, 'loot');
                    gameRef.current?.audioManager.play('crystal_hit');
                },
                onJelliesInitialized: (initialStats: JellyInitialStats[]) => {
                    const statsMap: Record<number, JellyStats> = {};
                    initialStats.forEach(s => {
                        statsMap[s.id] = { ...s };
                    });
                    setJellyStats(statsMap);
                    setAllJellyInfo(initialStats);
                },
                onSelectionChange: (selectedIds: number[]) => {
                    setSelectedJellyIds(selectedIds);
                },
                onJellyHpChange: (id: number, hp: number, maxHp: number) => {
                    setJellyStats(prev => ({
                        ...prev,
                        [id]: { ...(prev[id] || {}), hp, maxHp } as JellyStats
                    }));
                    if (hp <= 0) {
                        setSelectedJellyIds(currentSelected => currentSelected.filter(selectedId => selectedId !== id));
                    }
                },
                onJellyManaChange: (id: number, mana: number, maxMana: number) => {
                    setJellyStats(prev => ({
                        ...prev,
                        [id]: { ...(prev[id] || {}), mana, maxMana } as JellyStats
                    }));
                },
                onJellyLevelChange: (id: number, level: number, abilityLvl: number, abilityProg: number) => {
                    setJellyStats(prev => ({
                        ...prev,
                        [id]: { ...(prev[id] || {}), level, abilityLevel: abilityLvl, abilityProgress: abilityProg } as JellyStats
                    }));
                    if (abilityProg === 0) addNotification("Ability Evolved!", "levelup");
                },
                onTargetsUpdate: (targets: TargetScreenData[]) => {
                    setVisibleTargets(targets);
                },
                onTargetInfoUpdate: (target: Target | null) => {
                    setTargetInfo(target ? { ...target } : null);
                },
                onDamageDealt: (amount: number, screenPosition: { x: number, y: number }, type: 'player' | 'enemy' | 'heal', isCrit: boolean) => {
                    const id = damageNumberId.current++;
                    const newDamageNumber: DamageNumber = {
                        id,
                        text: type === 'heal' ? `+${amount}` : `${amount}${isCrit ? '!' : ''}`,
                        x: screenPosition.x,
                        y: screenPosition.y,
                        type: isCrit ? 'crit' : type,
                    };
                    setDamageNumbers(current => [...current, newDamageNumber]);

                    setTimeout(() => {
                        setDamageNumbers(current => current.filter(n => n.id !== id));
                    }, 1000);
                }
            };

            gameRef.current = new Game(canvasRef.current, updateCallbacks, selectedTeam, isMultiplayer);
            gameRef.current.init();

            if (isMultiplayer) {
                addNotification("Connected to Server Match!", "system");
            }

            addNotification("Welcome! Desktop: Right Click to Move. Mobile: Tap to Move.", "system");
        }

        return () => {
            if (gameState === 'playing' && gameRef.current) {
                gameRef.current.dispose();
                gameRef.current = null;
            }
        };
    }, [gameState, selectedTeam, isMultiplayer]);

    const handleSelect = (id: number | 'all') => {
        if (id === 'all') {
            gameRef.current?.toggleSelectAll();
        } else {
            gameRef.current?.toggleJellySelection(id);
        }
    };

    const handleHealAll = () => {
        const cost = 50;
        if (stats.gold >= cost) {
            setStats(s => ({ ...s, gold: s.gold - cost }));
            gameRef.current?.healJellies();
            addNotification("Healed all jellies!", "system");
        } else {
            addNotification("Not enough gold to heal (50g)", "system");
        }
    };

    const handleReviveAll = () => {
        const cost = 50;
        if (stats.crystal >= cost) {
            setStats(s => ({ ...s, crystal: s.crystal - cost }));
            gameRef.current?.reviveJellies();
            addNotification("Revived fallen jellies!", "system");
        } else {
            addNotification("Not enough crystal to revive (50 💎)", "system");
        }
    };

    const handlePotion = () => {
        const cost = 30;
        if (selectedJellyIds.length !== 1) {
            addNotification("Select exactly 1 Jelly to heal", "system");
            return;
        }
        if (stats.wood < cost) {
            addNotification("Not enough wood for potion (30 🪵)", "system");
            return;
        }

        const success = gameRef.current?.healJelly(selectedJellyIds[0], 0.2);
        if (success) {
            setStats(s => ({ ...s, wood: s.wood - cost }));
            addNotification("Used Healing Potion", "system");
        } else {
            addNotification("Cannot heal dead or invalid target", "system");
        }
    };

    const handleTransmute = () => {
        if (!transmuteSource) {
            addNotification("Select a source talisman", "system");
            return;
        }
        const sourceCount = inventory.find(i => i.element === transmuteSource)?.count || 0;
        if (sourceCount < 3) {
            addNotification(`Need 3 ${transmuteSource} talismans`, "system");
            return;
        }

        // Update Inventory
        setInventory(prev => {
            let newState = [...prev];
            // Remove 3 source
            newState = newState.map(i => i.element === transmuteSource ? { ...i, count: i.count - 3 } : i).filter(i => i.count > 0);

            // Add 1 target
            const targetIndex = newState.findIndex(i => i.element === transmuteTarget);
            if (targetIndex >= 0) {
                newState[targetIndex] = { ...newState[targetIndex], count: newState[targetIndex].count + 1 };
            } else {
                newState.push({
                    id: `talisman_${transmuteTarget}_crafted_${Date.now()}`,
                    name: `${transmuteTarget.charAt(0).toUpperCase() + transmuteTarget.slice(1)} Talisman`,
                    type: 'talisman',
                    element: transmuteTarget,
                    count: 1,
                    icon: ''
                });
            }
            return newState;
        });
        gameRef.current?.audioManager.play('magic_cast');
        addNotification("Transmutation Successful!", "system");
    };

    const handleUseItem = (item: InventoryItem) => {
        if (selectedJellyIds.length !== 1) {
            addNotification("Select exactly one Jelly to use item", "system");
            return;
        }

        const success = gameRef.current?.tryUseItem(item.id, selectedJellyIds[0]);
        if (success) {
            setInventory(prev => {
                const newState = prev.map(i => i.id === item.id ? { ...i, count: i.count - 1 } : i).filter(i => i.count > 0);
                return newState;
            });
        } else {
            addNotification("Cannot use this item on selected Jelly (Type mismatch or Max Level)", "system");
        }
    };

    if (gameState === 'lobby') {
        return <LobbyScreen onStartGame={startGame} />;
    }

    const firstSelectedId = selectedJellyIds[0];
    const displayStats = firstSelectedId !== undefined ? jellyStats[firstSelectedId] : null;
    const anyDead = Object.values(jellyStats).some((j: JellyStats) => j.hp <= 0);
    const anyHurt = Object.values(jellyStats).some((j: JellyStats) => j.hp < j.maxHp && j.hp > 0);

    const getAbilityTierName = (lvl: number) => {
        if (lvl === 1) return "Master (M)";
        if (lvl === 2) return "Grand (G)";
        if (lvl === 3) return "Perfect (P)";
        return "Normal";
    };

    return (
        <div className="relative w-full h-full select-none">
            <canvas ref={canvasRef} id="game-canvas"></canvas>

            {/* Controls Hint */}
            <div className="absolute top-20 left-4 text-gray-500 text-[10px] bg-black/40 p-2 rounded pointer-events-none z-0">
                <p><span className="text-gray-300 font-bold">Desktop:</span> Left Click Select / Right Click Move</p>
                <p><span className="text-gray-300 font-bold">Mobile:</span> Tap Move/Attack / Hold Inspect</p>
                {isMultiplayer && <p className="text-purple-400 font-bold mt-1">MULTIPLAYER ACTIVE</p>}
            </div>

            <div className="absolute top-0 left-0 w-full p-4 md:p-6 pointer-events-none">
                <ResourcePanel stats={stats} />
                <NotificationLog notifications={notifications} />
            </div>

            {/* Top Center Target Frame */}
            {targetInfo && <TargetFrame target={targetInfo} />}

            {/* Right Side Panel: Shop & Inventory */}
            <div className="absolute top-20 right-4 flex flex-col gap-2 pointer-events-auto w-52">
                <div className="flex flex-col gap-2 mb-2">
                    <button
                        onClick={handleHealAll}
                        disabled={!anyHurt || stats.gold < 50}
                        className={`px-3 py-2 rounded-lg font-bold border-2 text-xs transition-all
                    ${!anyHurt || stats.gold < 50
                                ? 'bg-gray-800 border-gray-600 text-gray-500 cursor-not-allowed'
                                : 'bg-green-600 border-green-400 text-white hover:bg-green-500'
                            }`}
                    >
                        Heal All (50g)
                    </button>
                    <button
                        onClick={handlePotion}
                        disabled={stats.wood < 30}
                        className={`px-3 py-2 rounded-lg font-bold border-2 text-xs transition-all
                    ${stats.wood < 30
                                ? 'bg-gray-800 border-gray-600 text-gray-500 cursor-not-allowed'
                                : 'bg-pink-600 border-pink-400 text-white hover:bg-pink-500'
                            }`}
                    >
                        Heal Potion (30 🪵)
                    </button>
                    <button
                        onClick={handleReviveAll}
                        disabled={!anyDead || stats.crystal < 50}
                        className={`px-3 py-2 rounded-lg font-bold border-2 text-xs transition-all
                    ${!anyDead || stats.crystal < 50
                                ? 'bg-gray-800 border-gray-600 text-gray-500 cursor-not-allowed'
                                : 'bg-yellow-600 border-yellow-400 text-white hover:bg-yellow-500'
                            }`}
                    >
                        Revive All (50 💎)
                    </button>
                </div>

                {/* Inventory Grid */}
                <div className="bg-gray-900/80 backdrop-blur border border-gray-600 rounded-lg p-2">
                    <h3 className="text-xs text-gray-400 uppercase font-bold mb-2">Inventory</h3>
                    <div className="grid grid-cols-4 gap-1">
                        {inventory.map((item, idx) => {
                            const style = ELEMENT_STYLES[item.element] || ELEMENT_STYLES[ElementalType.Normal];
                            return (
                                <div
                                    key={idx}
                                    className={`relative w-10 h-10 ${style.bg} border ${style.border} rounded flex items-center justify-center cursor-pointer hover:scale-110 transition-transform group shadow-lg`}
                                    onClick={() => handleUseItem(item)}
                                >
                                    <span className="text-lg filter drop-shadow-md">{style.icon}</span>
                                    <span className="absolute bottom-0 right-0 text-[9px] font-bold text-white bg-black/70 px-1 rounded-tl">{item.count}</span>

                                    {/* Tooltip */}
                                    <div className="absolute right-full mr-2 top-0 w-36 bg-black/95 border border-gray-600 text-white text-xs p-2 rounded hidden group-hover:block z-50 pointer-events-none">
                                        <p className="font-bold text-sm mb-1" style={{ color: style.border.replace('border-', 'text-') }}>{item.name}</p>
                                        <p className="text-gray-300 text-[10px]">Type: <span className="capitalize">{item.element}</span></p>
                                        <p className="text-gray-400 text-[10px] mt-1 italic">Drag onto a matching Jelly or Click while selected to upgrade ability.</p>
                                    </div>
                                </div>
                            );
                        })}
                        {Array.from({ length: Math.max(0, 8 - inventory.length) }).map((_, i) => (
                            <div key={`empty-${i}`} className="w-10 h-10 bg-black/20 border border-gray-800 rounded opacity-50"></div>
                        ))}
                    </div>
                </div>

                {/* Transmute UI */}
                <div className="bg-gray-900/80 backdrop-blur border border-gray-600 rounded-lg p-2 mt-2">
                    <h3 className="text-xs text-gray-400 uppercase font-bold mb-2">Altar (3:1)</h3>

                    {/* Source Selection */}
                    <div className="flex gap-1 mb-2 overflow-x-auto pb-1 scrollbar-hide">
                        {inventory.filter(i => i.count >= 3).map(item => {
                            const style = ELEMENT_STYLES[item.element];
                            const isSelected = transmuteSource === item.element;
                            return (
                                <div
                                    key={item.element}
                                    onClick={() => setTransmuteSource(item.element)}
                                    className={`w-8 h-8 shrink-0 rounded border cursor-pointer flex items-center justify-center ${style.bg} ${isSelected ? 'border-white ring-2 ring-white' : style.border}`}
                                >
                                    {style.icon}
                                </div>
                            );
                        })}
                        {inventory.filter(i => i.count >= 3).length === 0 && <span className="text-[10px] text-gray-500 italic">Collect 3 of a kind...</span>}
                    </div>

                    {/* Arrow */}
                    <div className="flex justify-center text-gray-500 text-[10px] mb-2">⬇️ CONVERT TO</div>

                    {/* Target Selection */}
                    <div className="flex gap-1 mb-2 overflow-x-auto pb-1 scrollbar-hide">
                        {Object.values(ElementalType).filter(t => t !== ElementalType.Normal).map(type => {
                            const style = ELEMENT_STYLES[type];
                            const isSelected = transmuteTarget === type;
                            return (
                                <div
                                    key={type}
                                    onClick={() => setTransmuteTarget(type)}
                                    className={`w-8 h-8 shrink-0 rounded border cursor-pointer flex items-center justify-center ${style.bg} ${isSelected ? 'border-white ring-2 ring-white' : 'border-gray-700 opacity-50'}`}
                                >
                                    {style.icon}
                                </div>
                            );
                        })}
                    </div>

                    <button
                        onClick={handleTransmute}
                        className="w-full bg-purple-800 hover:bg-purple-700 text-gray-200 text-xs font-bold py-1.5 rounded border border-purple-600 transition-colors"
                    >
                        Transmute
                    </button>
                </div>
            </div>

            {/* Floating Bars */}
            {visibleTargets.map(target => {
                if (targetInfo && target.id === targetInfo.id) return null;

                return (
                    <div key={target.id} className="target-hp-bar" style={{ left: `${target.screenPosition.x}px`, top: `${target.screenPosition.y}px`, opacity: target.hp < target.maxHp || target.type === 'monster' ? 1 : 0 }}>
                        <div className="target-hp-bar-inner" style={{ width: `${(target.hp / target.maxHp) * 100}%` }}></div>
                    </div>
                );
            })}

            {damageNumbers.map(dn => (
                <div
                    key={dn.id}
                    className={`damage-number 
                ${dn.type === 'player' ? 'damage-number-player' : ''}
                ${dn.type === 'enemy' ? 'damage-number-enemy' : ''}
                ${dn.type === 'heal' ? 'damage-number-heal' : ''}
                ${dn.type === 'super' ? 'damage-number-super' : ''}
                ${dn.type === 'weak' ? 'damage-number-weak' : ''}
                ${dn.type === 'crit' ? 'text-yellow-400 text-4xl animate-bounce z-50' : ''}
            `}
                    style={{ left: `${dn.x}px`, top: `${dn.y}px` }}>
                    {dn.text}
                </div>
            ))}

            <div className="absolute bottom-0 left-0 w-full p-4 md:p-6 pointer-events-none">
                <div className="flex items-end gap-4">
                    <div className="pointer-events-auto">
                        <JellySelector
                            jellies={allJellyInfo}
                            jellyStats={jellyStats}
                            selectedIds={selectedJellyIds}
                            onSelect={handleSelect}
                        />
                    </div>
                    <div className="flex-grow">
                        {displayStats && (
                            <div className="mb-2">
                                <div className="flex justify-between items-end mb-1">
                                    <span className="text-yellow-400 font-bold text-sm bg-black/60 px-2 rounded">
                                        Ability: {getAbilityTierName(displayStats.abilityLevel || 1)}
                                    </span>
                                    {displayStats.abilityLevel && displayStats.abilityLevel < 3 && (
                                        <span className="text-gray-300 text-xs bg-black/60 px-2 rounded">
                                            Progress: {displayStats.abilityProgress}/3
                                        </span>
                                    )}
                                </div>
                                <HPBar hp={displayStats.hp} maxHp={displayStats.maxHp} />
                                {displayStats.mana !== undefined && displayStats.maxMana !== undefined && (
                                    <ManaBar mana={displayStats.mana} maxMana={displayStats.maxMana} />
                                )}
                            </div>
                        )}
                        <XPBar xp={stats.xp} xpToNextLevel={stats.xpToNextLevel} level={stats.level} />
                    </div>
                </div>
            </div>
        </div>
    );
};

export default App;
