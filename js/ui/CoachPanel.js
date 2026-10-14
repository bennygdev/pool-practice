import { LAG_PERCENT } from '../match/Lag.js';
import { advise, spinLabel } from '../assist/CoachAdvice.js';

const lagAdvice = () => [
    'Lag: this one is all pace.',
    `Straight up the table, off the far cushion and back. Around ${LAG_PERCENT}% power is the ` +
    'length of the table and back — too soft and you die short, too hard and you ' +
    'come off the near rail and lose ground. Keep it your side of the middle and ' +
    'off the side cushions.',
];
const CONFIDENCE = { good: 'high percentage', fair: 'makeable', risky: 'risky' };

/**
 * The Coach panel: what a pro would do from here (pot, position or safety),
 * in words and drawn on the cloth. Advice only; it never moves the aim.
 */
class CoachPanel {
    constructor(gameState){
        this.gs = gameState;
        this.open = false;
        this.button = document.getElementById('coachBtn');
        this.headline = document.getElementById('coachHeadline');
        this.detail = document.getElementById('coachDetail');
        this.meta = document.getElementById('coachMeta');
    }

    toggle(){
        if (this.open) this.hide();
        else this.show();
    }

    show(){
        const gs = this.gs, mm = gs.matchManager;
        if (!gs.canShoot){
            gs.ui.log(mm.active && mm.turn === 'ai'
                ? 'Coach: wait until the AI has finished its shot'
                : 'Coach: wait for the table to settle');
            return;
        }

        gs.ballSetup.closeTemplates(); // the two drawers share a slot

        // A lag has no target ball; only pace matters.
        if (mm.active && mm.phase === 'lag'){
            this.showText(...lagAdvice());
            return;
        }

        const advice = advise(gs.advisor, gs.adviceContext());
        this.reveal(advice.headline, advice.detail);
        if (advice.confidence) this.chip(CONFIDENCE[advice.confidence], advice.confidence);
        if (advice.power !== undefined) this.chip(`power ~${Math.round(advice.power * 100)}%`);
        if (advice.spinY) this.chip(spinLabel(advice.spinY));

        // Pots are described, not drawn (that's the A key). Safeties and kicks
        // are about where the balls finish, so those are drawn.
        if (advice.kind === 'pot') gs.shotLines.clear();
        else gs.shotLines.drawAdvice(advice);
    }

    /** The panel with a plain headline and detail and nothing drawn. */
    showText(headline, detail){
        this.reveal(headline, detail);
        this.gs.shotLines.clear();
    }

    reveal(headline, detail){
        this.open = true;
        this.button.classList.add('active');
        this.gs.ui.show('coachPanel');
        this.headline.textContent = headline;
        this.detail.textContent = detail;
        this.meta.innerHTML = '';
    }

    chip(text, cls){
        const s = document.createElement('span');
        s.textContent = text;
        if (cls) s.className = cls;
        this.meta.appendChild(s);
    }

    hide(){
        if (!this.open) return;
        this.open = false;
        this.button.classList.remove('active');
        this.gs.ui.hide('coachPanel');
        this.gs.shotLines.clear();
    }
}

export { CoachPanel };
