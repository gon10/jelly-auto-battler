import React from 'react';

interface HPBarProps {
  hp: number;
  maxHp: number;
}

const HPBar: React.FC<HPBarProps> = ({ hp, maxHp }) => {
  const progressPercentage = maxHp > 0 ? (hp / maxHp) * 100 : 0;

  return (
    <div className="w-full max-w-md mx-auto mb-1">
      <div className="flex justify-between items-center mb-1 text-white">
        <span className="text-sm font-semibold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          HP
        </span>
        <span className="text-sm font-semibold bg-gray-900 bg-opacity-70 px-3 py-1 rounded-md">
          {Math.max(0, hp)} / {maxHp}
        </span>
      </div>
      <div className="w-full bg-gray-800 bg-opacity-70 rounded-full h-4 border-2 border-gray-600 shadow-inner">
        <div
          className="bg-red-600 h-full rounded-full transition-all duration-500 ease-out"
          style={{ width: `${progressPercentage}%` }}
        ></div>
      </div>
    </div>
  );
};

export default HPBar;