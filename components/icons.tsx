import React from 'react';

export const GoldIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" fill="url(#gold-gradient)" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="gold-gradient" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" style={{ stopColor: '#FBBF24', stopOpacity: 1 }} />
        <stop offset="100%" style={{ stopColor: '#F59E0B', stopOpacity: 1 }} />
      </linearGradient>
    </defs>
    <path d="M12 2L14.39 8.36L21 9.27L16.55 13.97L17.64 20.64L12 17.27L6.36 20.64L7.45 13.97L3 9.27L9.61 8.36L12 2Z" />
  </svg>
);

export const WoodIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" fill="url(#wood-gradient)" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="wood-gradient" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" style={{ stopColor: '#8D6E63', stopOpacity: 1 }} />
        <stop offset="100%" style={{ stopColor: '#6D4C41', stopOpacity: 1 }} />
      </linearGradient>
    </defs>
    <path d="M21.5,12.5c0-3.3-2.7-6-6-6s-6,2.7-6,6c0,2.8,1.9,5.2,4.5,5.8V19H8v2h10v-2h-3.5v-.8C19.6,17.7,21.5,15.3,21.5,12.5z M4,12 c0-2.2,1.8-4,4-4s4,1.8,4,4s-1.8,4-4,4S4,14.2,4,12z" />
  </svg>
);

export const CrystalIcon: React.FC = () => (
  <svg viewBox="0 0 24 24" fill="url(#crystal-gradient)" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="crystal-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" style={{ stopColor: '#8B5CF6', stopOpacity: 1 }} />
        <stop offset="100%" style={{ stopColor: '#6366F1', stopOpacity: 1 }} />
      </linearGradient>
    </defs>
    <path d="M12 2L2 8.5V15.5L12 22L22 15.5V8.5L12 2ZM12 4.47L19.53 9.5L12 14.53L4.47 9.5L12 4.47Z" />
  </svg>
);

export const SwordIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d="M22.7 14.7l-1.4-1.4-2-2-3-3-1.4-1.4L5.6 16.2l1.4 1.4 2 2 3 3 1.4 1.4 9.3-9.3zm-4.2-1.4L17 14.8l-9.2 9.2-1.4-1.4-1.4-1.4 9.2-9.2 1.5 1.5zM4.2 15.5l-1.4-1.4L1 12.7l-1-1 1.4-1.4 1.4-1.4 1 1 1.4 1.4-1.4 1.4z" />
  </svg>
);


export const FarmIcon: React.FC<{ className?: string }> = ({ className }) => (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
        <path d="M17.42 2.19L14.63 5L12.5 2.88L11.09 4.29L13.21 6.41L4.22 15.4L3.5 14.71L2.1 16.12L2.81 16.83L2.1 17.54L3.5 18.95L4.21 18.24L4.92 18.95L6.33 17.54L5.62 16.83L14.62 7.84L16.75 9.96L18.16 8.55L16 6.38L18.81 3.58L17.42 2.19M21 14V20H15V22H21A2 2 0 0 0 23 20V14H21Z" />
    </svg>
);