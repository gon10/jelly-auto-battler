
import React, { useState, useEffect } from 'react';
import { CHARACTER_POOL } from '../game/characterData';
import { CharacterConfig, ElementalType, JellyRole, PlayerProfile, MultiplayerRoom } from '../game/types';
import { Network } from '../game/Network';

interface LobbyScreenProps {
    onStartGame: (selectedTeam: CharacterConfig[], isMultiplayer: boolean) => void;
}

const typeColors: { [key in ElementalType]: string } = {
    [ElementalType.Fire]: 'text-red-500 border-red-500 bg-red-900/30',
    [ElementalType.Water]: 'text-blue-500 border-blue-500 bg-blue-900/30',
    [ElementalType.Grass]: 'text-green-500 border-green-500 bg-green-900/30',
    [ElementalType.Electric]: 'text-yellow-400 border-yellow-400 bg-yellow-900/30',
    [ElementalType.Rock]: 'text-stone-400 border-stone-400 bg-stone-800/50',
    [ElementalType.Psychic]: 'text-purple-400 border-purple-400 bg-purple-900/30',
    [ElementalType.Normal]: 'text-gray-400 border-gray-400 bg-gray-800/30',
};

const LobbyScreen: React.FC<LobbyScreenProps> = ({ onStartGame }) => {
    // Steps: 'intro' -> 'name_entry' -> 'mode_select' -> 'room_lobby' (MP) or 'team_select' (SP/MP)
    const [step, setStep] = useState<'intro' | 'name_entry' | 'mode_select' | 'room_lobby' | 'team_select'>('intro');
    const [playerName, setPlayerName] = useState('');
    const [isMultiplayer, setIsMultiplayer] = useState(false);
    const [team, setTeam] = useState<CharacterConfig[]>([]);

    // Multiplayer Room State
    const [roomCode, setRoomCode] = useState('');
    const [roomState, setRoomState] = useState<MultiplayerRoom | null>(null);
    const [isReady, setIsReady] = useState(false);

    useEffect(() => {
        const net = Network.getInstance();
        net.setCallbacks({
            onRoomState: (state: MultiplayerRoom) => {
                setRoomState(state);
                // Check if I am in the room
                const myId = net.socket?.id;
                const me = state.players.find(p => p.id === myId);
                if (me) {
                    setIsReady(me.isReady);
                    if (step !== 'room_lobby' && step !== 'team_select') {
                        setStep('room_lobby');
                    }
                }
            },
            onGameStart: (data: any) => {
                console.log("Game Starting!", data);
                onStartGame(team, true);
            }
        });
    }, [step, team, onStartGame]);

    const handleNameSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (playerName.trim().length > 0) {
            setStep('mode_select');
        }
    };

    const handleCreateRoom = () => {
        Network.getInstance().createRoom(playerName);
        // Wait for onRoomState to switch step
    };

    const handleJoinRoom = () => {
        if (!roomCode) return;
        Network.getInstance().joinRoom(roomCode, playerName);
    };

    const handleLeaveLobby = () => {
        Network.getInstance().leaveRoom();
        setRoomState(null);
        setStep('mode_select');
        setIsReady(false);
    };

    const handleToggleChar = (char: CharacterConfig) => {
        if (team.find(c => c.id === char.id)) {
            setTeam(team.filter(c => c.id !== char.id));
        } else {
            if (team.length < 3) {
                setTeam([...team, char]);
            }
        }
    };

    const handleReadyToggle = () => {
        if (team.length !== 3) return;
        // Optimistic update? No, wait for server
        Network.getInstance().setReady(team);
    };

    const isTeamFull = team.length === 3;

    // --- RENDERERS ---

    if (step === 'intro') {
        return (
            <div className="absolute inset-0 z-50 bg-gray-900 flex flex-col items-center justify-center p-6 bg-[url('https://images.unsplash.com/photo-1614726365723-49cfae967a62?q=80&w=2000&auto=format&fit=crop')] bg-cover bg-center">
                <div className="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
                <div className="relative z-10 text-center animate-fade-in-out-log" style={{ animationDuration: '1s' }}>
                    <h1 className="text-6xl font-black text-transparent bg-clip-text bg-gradient-to-br from-purple-400 to-pink-600 mb-4 drop-shadow-lg filter">
                        JELLY WARS
                    </h1>
                    <p className="text-xl text-gray-300 mb-8 font-light tracking-wide">Tactical Auto-Battler Arena</p>
                    <button
                        onClick={() => setStep('name_entry')}
                        className="px-10 py-4 bg-white text-black font-bold rounded-full hover:scale-105 transition-transform shadow-[0_0_20px_rgba(255,255,255,0.5)]"
                    >
                        ENTER ARENA
                    </button>
                </div>
            </div>
        );
    }

    if (step === 'name_entry') {
        return (
            <div className="absolute inset-0 z-50 bg-gray-900 flex flex-col items-center justify-center p-6">
                <h2 className="text-3xl font-bold text-white mb-6">Identity Verification</h2>
                <form onSubmit={handleNameSubmit} className="flex flex-col gap-4 w-full max-w-sm">
                    <input
                        type="text"
                        value={playerName}
                        onChange={(e) => setPlayerName(e.target.value)}
                        placeholder="Enter Username"
                        className="bg-gray-800 border border-gray-600 text-white px-6 py-4 rounded-lg text-center text-xl focus:border-purple-500 focus:outline-none placeholder-gray-500"
                        maxLength={12}
                        autoFocus
                    />
                    <button
                        type="submit"
                        disabled={playerName.length === 0}
                        className="bg-purple-600 hover:bg-purple-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold py-3 rounded-lg transition-colors"
                    >
                        CONFIRM
                    </button>
                </form>
            </div>
        );
    }

    if (step === 'mode_select') {
        return (
            <div className="absolute inset-0 z-50 bg-gray-900 flex flex-col items-center justify-center p-6 gap-6">
                <h2 className="text-3xl font-bold text-white mb-2">Select Operation Mode</h2>
                <p className="text-gray-400 mb-8">Welcome, <span className="text-purple-400 font-bold">{playerName}</span></p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 w-full max-w-4xl">
                    {/* Single Player */}
                    <div
                        onClick={() => { setIsMultiplayer(false); setStep('team_select'); }}
                        className="group relative bg-gray-800 border-2 border-gray-700 hover:border-blue-500 rounded-xl p-8 cursor-pointer transition-all hover:-translate-y-1"
                    >
                        <div className="absolute top-4 right-4 text-6xl opacity-10 group-hover:opacity-20 transition-opacity">👤</div>
                        <h3 className="text-2xl font-bold text-white mb-2 group-hover:text-blue-400">Single Player</h3>
                        <p className="text-gray-400 text-sm">Practice against AI. Farm resources, fight bosses, and explore the map at your own pace.</p>
                    </div>

                    {/* Multiplayer */}
                    <div className="bg-gray-800 border-2 border-gray-700 rounded-xl p-8 flex flex-col gap-4">
                        <div className="flex justify-between items-start">
                            <div>
                                <h3 className="text-2xl font-bold text-white mb-2">Multiplayer</h3>
                                <p className="text-gray-400 text-sm mb-4">5-Player FFA. First to Lvl 20 + 3 Kills wins.</p>
                            </div>
                            <div className="text-4xl opacity-20">🌐</div>
                        </div>

                        <div className="flex gap-2">
                            <button
                                onClick={() => { setIsMultiplayer(true); handleCreateRoom(); }}
                                className="flex-1 bg-gradient-to-r from-purple-600 to-purple-800 hover:from-purple-500 hover:to-purple-700 text-white font-bold py-2 rounded transition-all"
                            >
                                Create Room
                            </button>
                            <div className="flex-1 flex gap-1">
                                <input
                                    type="text"
                                    placeholder="Code"
                                    className="w-full bg-black/30 border border-gray-600 text-white px-2 rounded uppercase text-center font-mono"
                                    maxLength={4}
                                    value={roomCode}
                                    onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                                />
                                <button
                                    onClick={() => { setIsMultiplayer(true); handleJoinRoom(); }}
                                    disabled={roomCode.length < 4}
                                    className="bg-gray-700 hover:bg-gray-600 disabled:opacity-50 text-white px-3 rounded font-bold"
                                >
                                    Join
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (step === 'room_lobby' && roomState) {
        return (
            <div className="absolute inset-0 z-50 bg-gray-900 flex flex-col items-center justify-center p-6">
                <div className="w-full max-w-4xl bg-gray-800 border border-gray-700 rounded-xl p-8 shadow-2xl">
                    <div className="flex justify-between items-center mb-8 border-b border-gray-700 pb-4">
                        <div>
                            <h2 className="text-3xl font-bold text-white">Lobby <span className="text-purple-400 font-mono tracking-wider">{roomState.roomId}</span></h2>
                            <p className="text-gray-400 text-sm">Share this code with up to 4 friends.</p>
                        </div>
                        <div className="text-right">
                            <span className="text-2xl font-bold text-white">{roomState.players.length} / {roomState.maxPlayers}</span>
                            <p className="text-gray-500 text-xs uppercase font-bold">Players</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-5 gap-4 mb-8">
                        {[0, 1, 2, 3, 4].map(slotIdx => {
                            const player = roomState.players.find(p => p.slotIndex === slotIdx);
                            const isMe = player?.id === Network.getInstance().socket?.id;

                            return (
                                <div key={slotIdx} className={`
                                    h-40 rounded-lg border-2 flex flex-col items-center justify-center gap-2 p-2 transition-all
                                    ${player
                                        ? (player.isReady ? 'border-green-500 bg-green-900/20' : 'border-gray-500 bg-gray-700/50')
                                        : 'border-gray-800 bg-black/20 border-dashed'}
                                `}>
                                    {player ? (
                                        <>
                                            <div className="w-12 h-12 rounded-full bg-gradient-to-br from-blue-400 to-purple-500 flex items-center justify-center text-white font-bold text-xl shadow-lg">
                                                {player.name.charAt(0).toUpperCase()}
                                            </div>
                                            <span className={`font-bold truncate w-full text-center ${isMe ? 'text-yellow-400' : 'text-white'}`}>
                                                {player.name} {isMe && '(You)'}
                                            </span>
                                            <span className={`text-xs px-2 py-1 rounded font-bold uppercase ${player.isReady ? 'bg-green-600 text-white' : 'bg-gray-600 text-gray-400'}`}>
                                                {player.isReady ? 'READY' : 'PREPARING'}
                                            </span>
                                        </>
                                    ) : (
                                        <span className="text-gray-600 font-bold text-sm uppercase">Empty Slot</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    <div className="flex justify-center gap-4">
                        <button
                            onClick={handleLeaveLobby}
                            className="bg-red-900/50 hover:bg-red-900 text-red-300 font-bold py-3 px-8 rounded-lg border border-red-800 transition-all"
                        >
                            LEAVE
                        </button>
                        <button
                            onClick={() => setStep('team_select')}
                            className="bg-blue-600 hover:bg-blue-500 text-white font-bold py-3 px-8 rounded-lg shadow-lg hover:shadow-blue-500/30 transition-all flex items-center gap-2"
                        >
                            <span>⚔️</span> SELECT TEAM
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // --- Team Selection (Reused/Modified for MP) ---
    return (
        <div className="absolute inset-0 z-50 bg-gray-900 flex flex-col items-center justify-center p-6">
            <h1 className="text-3xl font-bold text-white mb-2 tracking-widest uppercase text-center">
                {isMultiplayer ? 'Draft Your Squad' : 'Assemble Your Team'}
            </h1>
            <p className="text-gray-400 mb-6 text-center">
                {isMultiplayer ? 'Win Condition: Reach Lvl 20 + 3 Eliminations' : 'Practice Mode'}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 max-w-6xl mb-8 overflow-y-auto max-h-[50vh] p-2 scrollbar-thin scrollbar-thumb-gray-600">
                {CHARACTER_POOL.map(char => {
                    const isSelected = team.find(c => c.id === char.id);
                    const isFull = team.length >= 3;

                    return (
                        <div
                            key={char.id}
                            onClick={() => handleToggleChar(char)}
                            className={`
                                relative p-4 rounded-xl border-2 cursor-pointer transition-all duration-200
                                flex flex-col gap-2
                                ${isSelected ? 'border-yellow-400 bg-yellow-900/20 scale-105 shadow-[0_0_15px_rgba(250,204,21,0.3)]' : 'border-gray-700 bg-gray-800 hover:border-gray-500'}
                                ${!isSelected && isFull ? 'opacity-50 grayscale cursor-not-allowed' : ''}
                            `}
                        >
                            <div className="flex justify-between items-start">
                                <div className="flex items-center gap-3">
                                    <div className="w-12 h-12 rounded-full border-2 border-white/20" style={{ backgroundColor: '#' + char.color.toString(16).padStart(6, '0') }}></div>
                                    <div>
                                        <h3 className="text-xl font-bold text-white">{char.name}</h3>
                                        <span className={`text-xs font-bold px-2 py-0.5 rounded border ${typeColors[char.type]}`}>
                                            {char.type.toUpperCase()}
                                        </span>
                                    </div>
                                </div>
                                <span className="text-xs text-gray-400 uppercase tracking-wider font-bold">{JellyRole[char.role]}</span>
                            </div>

                            <p className="text-sm text-gray-300 mt-2 h-10 line-clamp-2">{char.description}</p>

                            {isSelected && (
                                <div className="absolute -top-2 -right-2 bg-yellow-500 text-black font-bold rounded-full w-6 h-6 flex items-center justify-center">
                                    ✓
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            <div className="flex gap-4 items-center">
                <div className="text-white font-bold mr-4">
                    Team: <span className={isTeamFull ? "text-green-400" : "text-yellow-500"}>{team.length} / 3</span>
                </div>

                {isMultiplayer ? (
                    <div className="flex gap-4">
                        <button
                            onClick={() => setStep('room_lobby')}
                            className="bg-gray-700 hover:bg-gray-600 text-white font-bold py-3 px-6 rounded-lg"
                        >
                            Back to Lobby
                        </button>
                        <button
                            onClick={handleReadyToggle}
                            disabled={!isTeamFull}
                            className={`
                                px-8 py-3 rounded-full font-bold text-lg uppercase tracking-wider transition-all
                                ${isTeamFull
                                    ? (isReady ? 'bg-green-600 text-white shadow-[0_0_20px_rgba(34,197,94,0.6)]' : 'bg-yellow-600 text-white hover:bg-yellow-500')
                                    : 'bg-gray-700 text-gray-500 cursor-not-allowed'}
                            `}
                        >
                            {isReady ? 'READY!' : 'LOCK IN'}
                        </button>
                    </div>
                ) : (
                    <div className="flex gap-4">
                        <button
                            onClick={() => setStep('mode_select')}
                            className="bg-gray-700 hover:bg-gray-600 text-white font-bold py-3 px-6 rounded-lg"
                        >
                            Back
                        </button>
                        <button
                            onClick={() => isTeamFull && onStartGame(team, false)}
                            disabled={!isTeamFull}
                            className={`
                                px-8 py-3 rounded-full font-bold text-lg uppercase tracking-wider transition-all
                                ${isTeamFull
                                    ? 'bg-gradient-to-r from-yellow-500 to-orange-500 text-white shadow-lg hover:scale-105 hover:shadow-yellow-500/50'
                                    : 'bg-gray-700 text-gray-500 cursor-not-allowed'}
                            `}
                        >
                            Start Game
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

export default LobbyScreen;
