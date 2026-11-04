import { LAG_PERCENT } from '../match/Lag.js';
import { advise, adviseEscape, advisePlan, thinkAhead, tipLabel } from '../assist/CoachAdvice.js';
import { EscapeSearch } from '../assist/EscapeSearch.js';
import { drawSpinPad } from './SpinControl.js';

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
 * the way out of a snooker), in words, with the tip on a small spin pad and
 * the plan drawn on the cloth. Advice only; it never moves the aim or the
 * pad.
 */
class CoachPanel {
    constructor(gameState){
        this.gs = gameState;
        this.open = false;
        this.button = document.getElementById('coachBtn');
        this.headline = document.getElementById('coachHeadline');
        this.detail = document.getElementById('coachDetail');
        this.meta = document.getElementById('coachMeta');
        this.tipCanvas = document.getElementById('coachTipCanvas');
        this.tipLabel = document.getElementById('coachTipLabel');
        // The search in progress (the plan for a pot, or a snooker escape)
        // and how to turn its answer into advice.
        this.work = null;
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
        const userElev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        if (advice.kind === 'escape'){
            // Snookered: the answer comes from the search, a frame at a time.
            const search = new EscapeSearch(gs.game, advice.targets, {
                legal: ctx.targets, rules: ctx.rules, opponents: ctx.opponents, userElev,
            });
            this.work = { search, finish: s => adviseEscape(gs.advisor, s, ctx) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        if (advice.kind === 'think'){
            // A pot: planned three balls ahead, a frame at a time.
            const search = thinkAhead(gs.advisor, ctx, userElev);
            this.work = { search, finish: s => advisePlan(gs.advisor, s, advice, ctx) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        this.render(advice);
    }

    /** Show `advice`: words, chips, the tip, and the plan drawn on the
        cloth. */
    render(advice){
        const gs = this.gs;
        this.reveal(advice.headline, advice.detail);
        if (advice.kind === 'pot') this.chip(`pot chance ${potPercent(advice.potChance)}`, advice.confidence);
        else if (advice.kind === 'safety') this.chip(`leaves them ${potPercent(advice.leftChance)}`, advice.confidence);
        else if (advice.confidence) this.chip(CONFIDENCE[advice.confidence], advice.confidence);
        if (advice.power !== undefined){
            this.chip(`power ~${Math.round(advice.power * 100)}%`);
            this.showTip(advice.spinX || 0, advice.spinY || 0);
        }

        // Pots are described, not drawn (that's the A key), apart from where
        // the cue ball should stop. Safeties and escapes are about where the
        // balls finish, so those are drawn.
        if (advice.kind === 'pot') gs.shotLines.drawZones(advice);
        else gs.shotLines.drawAdvice(advice);
    }

    /** The tip to strike, on a small copy of the spin pad. */
    showTip(x, y){
        drawSpinPad(this.tipCanvas.getContext('2d'), this.tipCanvas.width, x, y, -1, 11);
        this.tipLabel.textContent = `Tip: ${tipLabel(x, y)}`;
        this.tipCanvas.classList.remove('hide');
    }

    /** One step of the search per frame. The table moving drops it and
        closes the panel. */
    update(){
        const w = this.work;
        if (!w) return;
        if (!this.gs.canShoot){
            this.hide();
            return;
        }
        if (!w.search.done){
            w.search.step();
            return;
        }
        this.work = null;
        this.render(w.finish(w.search));
    }

    /** The panel with a plain headline and detail and nothing drawn. */
    showText(headline, detail){
        this.reveal(headline, detail);
        this.gs.shotLines.clear();
    }

    /** Open the panel on `headline` and `detail` (paragraphs split on
        newlines), with no chips or tip yet. */
    reveal(headline, detail){
        this.open = true;
        this.button.classList.add('active');
        this.gs.ui.show('coachPanel');
        this.headline.textContent = headline;
        this.detail.innerHTML = '';
        for (const text of detail.split('\n')){
            const p = document.createElement('p');
            p.textContent = text;
            this.detail.appendChild(p);
        }
        this.meta.innerHTML = '';
        this.tipLabel.textContent = '';
        this.tipCanvas.classList.add('hide');
    }

    chip(text, cls){
        const s = document.createElement('span');
        s.textContent = text;
        if (cls) s.className = cls;
        this.meta.appendChild(s);
    }

    hide(){
        this.work = null;
        if (!this.open) return;
        this.open = false;
        this.button.classList.remove('active');
        this.gs.ui.hide('coachPanel');
        this.gs.shotLines.clear();
    }
}

export { CoachPanel };
