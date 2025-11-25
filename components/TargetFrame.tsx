import React from "react";
import { Target, ElementalType, TargetType } from "../game/types";

interface TargetFrameProps {
  target: Target;
}

const ELEMENT_ICONS: Record<ElementalType, string> = {
  [ElementalType.Fire]: "🔥",
  [ElementalType.Water]: "💧",
  [ElementalType.Grass]: "🌿",
  [ElementalType.Electric]: "⚡",
  [ElementalType.Rock]: "🪨",
  [ElementalType.Psychic]: "🔮",
  [ElementalType.Normal]: "⚪",
};

const ELEMENT_COLORS: Record<ElementalType, string> = {
  [ElementalType.Fire]: "text-red-500 border-red-500",
  [ElementalType.Water]: "text-blue-400 border-blue-400",
  [ElementalType.Grass]: "text-green-500 border-green-500",
  [ElementalType.Electric]: "text-yellow-400 border-yellow-400",
  [ElementalType.Rock]: "text-stone-400 border-stone-400",
  [ElementalType.Psychic]: "text-purple-400 border-purple-400",
  [ElementalType.Normal]: "text-gray-400 border-gray-400",
};

const TargetFrame: React.FC<TargetFrameProps> = ({ target }) => {
  const hpPercent = (target.hp / target.maxHp) * 100;
  const isMonster = target.type === TargetType.Monster;
  const elType = target.elementalType || ElementalType.Normal;

  return (
    <div className="absolute top-[60px] sm:top-[80px] left-1/2 transform -translate-x-1/2 w-[clamp(200px,50vw,320px)] bg-gray-900/90 border-2 border-gray-600 rounded-lg p-2 sm:p-3 shadow-xl backdrop-blur-md flex flex-col gap-1 sm:gap-2 pointer-events-none select-none z-40">
      {/* Header */}
      <div className="flex justify-between items-start">
        <div className="flex items-center gap-1 sm:gap-2">
          <div
            className={`w-8 h-8 sm:w-10 sm:h-10 rounded bg-black/50 border-2 flex items-center justify-center text-base sm:text-xl ${ELEMENT_COLORS[elType]}`}
          >
            {ELEMENT_ICONS[elType]}
          </div>
          <div className="flex flex-col">
            <span className="text-white font-bold text-xs sm:text-sm tracking-wider truncate max-w-[100px] sm:max-w-[150px]">
              {target.name || "Unknown"}
            </span>
            <div className="flex gap-1 sm:gap-2 text-[8px] sm:text-[10px] font-bold uppercase">
              <span className="text-gray-400">
                {isMonster ? "Enemy" : "Resource"}
              </span>
              {isMonster && (
                <span className="text-yellow-500">Lvl {target.level}</span>
              )}
            </div>
          </div>
        </div>

        {isMonster && (
          <div className="flex flex-col items-end">
            <span className="text-white font-bold text-xs">
              DMG: {target.damage}
            </span>
            <span className="text-gray-400 text-[10px]">
              XP: {target.xpValue}
            </span>
          </div>
        )}
      </div>

      {/* HP Bar */}
      <div className="relative w-full h-4 sm:h-5 bg-black rounded border border-gray-700 overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-red-700 to-red-500 transition-all duration-200"
          style={{ width: `${hpPercent}%` }}
        ></div>
        <span className="absolute inset-0 flex items-center justify-center text-[10px] sm:text-xs font-bold text-white drop-shadow-md">
          {Math.ceil(target.hp)} / {target.maxHp}
        </span>
      </div>

      {/* Debuffs (Visual Placeholder) */}
      {target.debuffs && target.debuffs.length > 0 && (
        <div className="flex gap-1 mt-1">
          {target.debuffs.map((d, i) => (
            <div
              key={i}
              className="w-4 h-4 rounded bg-purple-800 border border-purple-500"
              title={d.type}
            ></div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TargetFrame;
