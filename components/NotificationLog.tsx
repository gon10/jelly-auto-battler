import React from 'react';
import { Notification } from '../App';

interface NotificationLogProps {
  notifications: Notification[];
}

const typeStyles: { [key in Notification['type']]: string } = {
    resource: 'text-yellow-300',
    xp: 'text-purple-400',
    loot: 'text-green-400',
    levelup: 'text-blue-400 font-bold',
    system: 'text-red-500 font-bold',
};

const NotificationLog: React.FC<NotificationLogProps> = ({ notifications }) => {
  return (
    <div className="notification-log">
      {notifications.map(n => (
        <div key={n.id} className={`notification-item ${typeStyles[n.type]}`}>
          {n.message}
        </div>
      ))}
    </div>
  );
};

export default NotificationLog;
