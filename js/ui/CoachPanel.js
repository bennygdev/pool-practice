import { LAG_PERCENT } from '../match/Lag.js';
import { advise, adviseEscape, spinLabel } from '../assist/CoachAdvice.js';
import { EscapeSearch } from '../assist/EscapeSearch.js';

const lagAdvice = () => [
    'Lag: this one is all pace.',
    `Straight up the table, off the far cushion and back. Around ${LAG_PERCENT}% power is the ` +
    'length of the table and back — too soft and you die short, too hard and you ' +
    'come off the near rail and lose ground. Keep it your side of the middle and ' +
    'off the side cushions.',
];
const CONFIDENCE = { good: 'high percentage', fair: 'makeable', risky: 'risky' };
// A pot chance to the nearest 5%, never shown as 0 or 100.
const potPercent = p => `~${Math.min(99, Math.max(1, Math.round(p * 20) * 5))}%`;

/**
 * The Coach panel: what a pro would do from here (pot, position, safety or
 * the way out of a snooker), in words and drawn on the cloth. Advice only;
 * it never moves the aim.
 */
class CoachPanel {
    constructor(gameState){
        this.gs = gameState;
        this.open = false;
        this.button = document.getElementById('coachBtn');
        this.headline = document.getElementById('coachHeadline');
        this.detail = document.getElementById('coachDetail');
        this.meta = document.getElementById('coachMeta');
        // The escape search in progress, and the context it was asked in.
        this.escape = null;
        this.escapeCtx = null;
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

        const ctx = gs.adviceContext();
        const advice = advise(gs.advisor, ctx);
        if (advice.kind === 'escape'){
            // Snookered: the answer comes from the search, a frame at a time.
            this.escape = new EscapeSearch(gs.game, advice.targets, {
                legal: ctx.targets, rules: ctx.rules, opponents: ctx.opponents,
                userElev: gs.cueStick.enabled ? gs.cueStick.userElev : null,
            });
            this.escapeCtx = ctx;
            this.showText(advice.headline, advice.detail);
            return;
        }
        this.render(advice);
    }

    /** Show `advice`: words, chips, and the plan drawn on the cloth. */
    render(advice){
        const gs = this.gs;
        this.reveal(advice.headline, advice.detail);
        if (advice.kind === 'pot') this.chip(`pot chance ${potPercent(advice.potChance)}`, advice.confidence);
        else if (advice.kind === 'safety') this.chip(`leaves them ${potPercent(advice.leftChance)}`, advice.confidence);
        else if (advice.confidence) this.chip(CONFIDENCE[advice.confidence], advice.confidence);
        if (advice.power !== undefined) this.chip(`power ~${Math.round(advice.power * 100)}%`);
        if (advice.spinY) this.chip(spinLabel(advice.spinY));

        // Pots are described, not drawn (that's the A key). Safeties and
        // escapes are about where the balls finish, so those are drawn.
        if (advice.kind === 'pot') gs.shotLines.clear();
        else gs.shotLines.drawAdvice(advice);
    }

    /** One step of the escape search per frame. The table moving drops it
        and closes the panel. */
    update(){
        const s = this.escape;
        if (!s) return;
        if (!this.gs.canShoot){
            this.hide();
            return;
        }
        if (!s.done){
            s.step();
            return;
        }
        this.escape = null;
        this.render(adviseEscape(this.gs.advisor, s, this.escapeCtx));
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
        this.escape = null;
        if (!this.open) return;
        this.open = false;
        this.button.classList.remove('active');
        this.gs.ui.hide('coachPanel');
        this.gs.shotLines.clear();
    }
}

export { CoachPanel };
