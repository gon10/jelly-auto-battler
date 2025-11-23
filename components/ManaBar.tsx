import React from 'react';

interface ManaBarProps {
  mana: number;
  maxMana: number;
}

const ManaBar: React.FC<ManaBarProps> = ({ mana, maxMana }) => {
  const progressPercentage = maxMana > 0 ? (mana / maxMana) * 100 : 0;

  return (
    <div className="w-full max-w-md mx-auto mb-1">
      <div className="flex justify-between items-center mb-1 text-white">
        <span className="text-sm font-semibold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          Mana
        </span>
        <span className="text-sm font-semibold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          {Math.max(0, mana)} / {maxMana}
        </span>
      </div>
      <div className="w-full bg-gray-800 bg-opacity-70 rounded-full h-4 border-2 border-gray-600 shadow-inner">
        <div
          className="bg-blue-500 h-full rounded-full transition-all duration-500 ease-out"
          style={{ width: `${progressPercentage}%` }}
        ></div>
      </div>
    </div>
  );
};

export default ManaBar;
