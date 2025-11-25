import React from "react";
import { GameStats } from "../game/types";
import { GoldIcon, WoodIcon, CrystalIcon } from "./icons";

interface ResourcePanelProps {
  stats: GameStats;
}

const ResourceItem: React.FC<{ icon: React.ReactNode; value: number }> = ({
  icon,
  value,
}) => (
  <div className="flex items-center bg-gray-900 bg-opacity-70 backdrop-blur-sm text-white px-2 sm:px-4 py-1 sm:py-2 rounded-lg shadow-lg border border-gray-700">
    <div className="w-4 h-4 sm:w-6 sm:h-6 mr-1 sm:mr-3">{icon}</div>
    <span className="text-sm sm:text-lg font-bold tracking-wider">{value}</span>
  </div>
);

const ResourcePanel: React.FC<ResourcePanelProps> = ({ stats }) => {
  return (
    <div className="flex space-x-1 sm:space-x-4">
      <ResourceItem icon={<GoldIcon />} value={stats.gold} />
      <ResourceItem icon={<WoodIcon />} value={stats.wood} />
      <ResourceItem icon={<CrystalIcon />} value={stats.crystal} />
    </div>
  );
};

export default ResourcePanel;
