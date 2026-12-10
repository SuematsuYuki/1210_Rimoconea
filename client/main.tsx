import { createRoot } from 'react-dom/client';
import { Host } from './host.js';
import { Player } from './player.js';
import { Screen } from './screen.js';
import './style.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');
const path = location.pathname.replace(/\/$/, '');
createRoot(root).render(path === '/host' ? <Host /> : path === '/screen' ? <Screen /> : <Player />);
