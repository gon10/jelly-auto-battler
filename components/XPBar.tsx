
import React from 'react';

interface XPBarProps {
  xp: number;
  xpToNextLevel: number;
  level: number;
}

const XPBar: React.FC<XPBarProps> = ({ xp, xpToNextLevel, level }) => {
  const progressPercentage = (xp / xpToNextLevel) * 100;

  return (
    <div className="w-full max-w-md mx-auto">
      <div className="flex justify-between items-center mb-1 text-white">
        <span className="text-lg font-bold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          Level {level}
        </span>
        <span className="text-sm font-semibold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          {xp} / {xpToNextLevel} XP
        </span>
      </div>
      <div className="w-full bg-gray-800 bg-opacity-70 rounded-full h-4 border-2 border-gray-600 shadow-inner">
        <div
          className="bg-purple-600 h-full rounded-full transition-all duration-500 ease-out"
          style={{ width: `${progressPercentage}%` }}
        ></div>
      </div>
    </div>
  );
};

export default XPBar;
