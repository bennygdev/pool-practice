import { Game } from './game/Game.js';
import { trackVisit } from './tracker.js';

document.addEventListener('DOMContentLoaded', () => {
    window.game = new Game();
    trackVisit();
});
