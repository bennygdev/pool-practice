import { lagSetup } from '../match/Lag.js';
import { tableView } from '../match/Rules.js';
import { advise, adviseEscape, advisePlan, adviseFoulChoice, adviseBreakOff, adviseSafety, coachSafety, thinkAhead,
         tipLabel } from '../assist/CoachAdvice.js';
import { EscapeSearch } from '../assist/EscapeSearch.js';
import { drawSpinPad } from './SpinControl.js';

// The lag's power is the table's own (Lag.lagSetup: 34% on pool, 40% on
// snooker's longer table).
const lagAdvice = game => {
    const percent = lagSetup(game).percent;
    return game.onSnooker ? [
        'Lag: this one is all pace.',
        `Straight up the table, off the top cushion and back. Around ${percent}% power is the ` +
        'length of the table and back: too soft and you die short, too hard and you ' +
        'come off the baulk cushion and lose ground. Keep it your side of the middle and ' +
        'off the side cushions.',
    ] : [
        'Lag: this one is all pace.',
        `Straight up the table, off the far cushion and back. Around ${percent}% power is the ` +
        'length of the table and back — too soft and you die short, too hard and you ' +
        'come off the near rail and lose ground. Keep it your side of the middle and ' +
        'off the side cushions.',
    ];
};
// Snooker: who breaks off, the lag winner's choice (rule 3(a)); the
// break-off then alternates (rule 3(b)).
const BREAK_CHOICE = [
    'Who breaks off: your choice.',
    'The break-off is a safety, not a pot: you clip the end red of the pack, bring the cue ball back ' +
    'to baulk and leave the first chance at a red to the other player.\n' +
    'Break off to practise it (open the coach at the table and it talks you through it). Let the AI ' +
    'break if you would rather have that first chance yourself.\n' +
    'In a match of more than one frame the break-off then takes turns, so whoever breaks the first ' +
    'frame also breaks the deciding frame if the match goes that far.',
];
const CONFIDENCE = { good: 'high percentage', fair: 'makeable', risky: 'risky' };
// The choices after the opponent's foul, as the coach's chip names them.
const FOUL_CHOICE = { play: 'play on', playAgain: 'make them play again', replace: 'put the balls back' };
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
        const foul = this.foulChoice();
        const breakChoice = !foul && this.breakChoice();
        if (!gs.canShoot && !foul && !breakChoice){
            gs.ui.log(mm.active && mm.turn === 'ai'
                ? 'Coach: wait until the AI has finished its shot'
                : 'Coach: wait for the table to settle');
            return;
        }

        gs.ballSetup.closeTemplates(); // the two drawers share a slot

        // Snooker: the lag is won and the player chooses who breaks off.
        if (breakChoice){
            this.showText(...BREAK_CHOICE);
            return;
        }

        // A lag has no target ball; only pace matters.
        if (mm.active && mm.phase === 'lag'){
            this.showText(...lagAdvice(gs.game));
            return;
        }

        const ctx = this.context();
        if (foul){
            this.render(this.fromHand(foul.inHand, () => adviseFoulChoice(gs.advisor, ctx, foul)));
            return;
        }
        this.follow(advise(gs.advisor, ctx), ctx);
    }

    /** Show `advice`, or start the search it calls for, a frame at a time
        (update), whose answer is followed in turn. `plan` is the pot plan
        a safety check was called from (advisePlan). */
    follow(advice, ctx, plan = null){
        const gs = this.gs;
        const userElev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        if (advice.kind === 'escape' && !advice.shot){
            // Snookered: the answer comes from the search, a frame at a time
            // (and is an escape too, with its shot: that one is shown).
            const search = new EscapeSearch(gs.game, advice.targets, {
                legal: ctx.targets, rules: ctx.rules, opponents: ctx.opponents, userElev,
            });
            this.work = { search, ctx, finish: s => adviseEscape(gs.advisor, s, ctx) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        if (advice.kind === 'breakoffCheck'){
            // The snooker break-off: its physics run, a frame later.
            this.work = { search: advice.search, ctx, finish: s => adviseBreakOff(gs.advisor, s) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        if (advice.kind === 'think'){
            // A pot: planned three balls ahead, a frame at a time.
            const search = thinkAhead(gs.advisor, ctx, userElev);
            this.work = { search, ctx, plan: search, finish: s => advisePlan(gs.advisor, s, advice, ctx) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        if (advice.kind === 'safetyCheck'){
            // A pool safety: played out in the shadow physics (the same
            // search the A key uses on this table).
            const search = coachSafety(gs.advisor, ctx, userElev);
            this.work = { search, ctx, finish: s => adviseSafety(gs.advisor, s, advice, ctx, plan) };
            this.showText(advice.headline, advice.detail);
            return;
        }
        this.render(advice);
    }

    /** Snooker: the AI has fouled and the player is choosing what happens
        (SnookerMatch's dialog): { options, freeBall, inHand, penalty }, or
        null. */
    foulChoice(){
        const gs = this.gs, mm = gs.matchManager;
        const sm = mm.active ? mm.snooker : null;
        if (!sm || gs.state !== 'deciding') return null;
        const p = sm.rules.pending;
        if (!p || p.chooser !== 'player') return null;
        const v = sm.lastVerdict || {};
        return { options: p.options, freeBall: p.freeBall, inHand: p.inHand, penalty: v.penalty || 4 };
    }

    /** Snooker: the player won the lag and is choosing who breaks off
        (SnookerMatch.afterLag's dialog, the only choice with no foul
        pending). */
    breakChoice(){
        const gs = this.gs, mm = gs.matchManager;
        const sm = mm.active ? mm.snooker : null;
        return !!sm && gs.state === 'deciding' && !sm.rules.pending;
    }

    /** The advice context (GameState.adviceContext), on the snooker table
        with what the rules say about the turn as `snookerState`: { inHand,
        freeBall, onIds (the real ball on), needs (snookers required),
        behind, left (points on the table), missCalled (a miss can be
        called: nobody needs snookers before the stroke) }. */
    context(){
        const gs = this.gs, ctx = gs.adviceContext();
        const rules = ctx.rules;
        if (!gs.game.onSnooker || !rules || rules.id !== 'snooker') return ctx;
        const mm = gs.matchManager, table = tableView(gs.game.balls);
        if (!mm.active){
            return { ...ctx, snookerState: { inHand: gs.practiceCueInHand(), onIds: ctx.targets.map(b => b.id) } };
        }
        const on = rules.ballOn('player', table);
        const needs = rules.snookersRequired('player', table);
        return { ...ctx, snookerState: {
            inHand: mm.ballInHand === 'player' || (rules.inHand && rules.striker === 'player')
                    || !!(rules.pending && rules.pending.inHand),
            freeBall: on.freeBall, onIds: on.ids, needs,
            behind: rules.scores.ai - rules.scores.player, left: rules.pointsLeft(table),
            missCalled: !needs && !rules.snookersRequired('ai', table),
        } };
    }

    /** Run `fn` with the cue ball, if it is in hand off the table, on its
        spot in the D, so the advice sees the shots from there. */
    fromHand(inHand, fn){
        const game = this.gs.game, cue = game.cueball;
        if (!inHand || (cue.onTable && !cue.fallen)) return fn();
        const at = cue.mesh.position.clone(), fallen = cue.fallen, onTable = cue.onTable;
        const p = game.dSpot();
        cue.mesh.position.set(p.x, at.y, p.z);
        cue.fallen = false;
        cue.onTable = true;
        try { return fn(); }
        finally {
            cue.mesh.position.copy(at);
            cue.fallen = fallen;
            cue.onTable = onTable;
        }
    }

    /** Show `advice`: words, chips, the tip, and the plan drawn on the
        cloth. */
    render(advice){
        const gs = this.gs;
        this.reveal(advice.headline, advice.detail);
        if (advice.kind === 'pot') this.chip(`pot chance ${potPercent(advice.potChance)}`, advice.confidence);
        else if (advice.kind === 'safety') this.chip(`leaves them ${potPercent(advice.leftChance)}`, advice.confidence);
        else if (advice.kind === 'foul') this.chip(FOUL_CHOICE[advice.choice], advice.confidence);
        else if (advice.confidence) this.chip(CONFIDENCE[advice.confidence], advice.confidence);
        if (advice.power !== undefined){
            this.chip(`power ~${Math.round(advice.power * 100)}%`);
            this.showTip(advice.spinX || 0, advice.spinY || 0);
        }

        // Pots are described, not drawn (that's the A key), apart from where
        // the cue ball should stop. Safeties and escapes are about where the
        // balls finish, so those are drawn. A snooker break-off also marks
        // where to place the cue ball in the D.
        if (advice.kind === 'pot') gs.shotLines.drawZones(advice);
        else gs.shotLines.drawAdvice(advice);
        if (advice.placeAt){
            gs.shotLines.addZone(advice.placeAt, 0x00ff88, 0.05, 0.3);
            gs.shotLines.group.visible = true;
        }
    }

    /** The tip to strike, on a small copy of the spin pad. */
    showTip(x, y){
        drawSpinPad(this.tipCanvas.getContext('2d'), this.tipCanvas.width, x, y, -1, 11);
        this.tipLabel.textContent = `Tip: ${tipLabel(x, y, this.gs.game.onSnooker)}`;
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
            // A safety search the A key is working out too is stepped there.
            const safe = this.gs.aimHelp.safe;
            if (!safe || safe.search !== w.search) w.search.step();
            return;
        }
        this.work = null;
        this.follow(w.finish(w.search), w.ctx, w.plan || null);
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
        this.gs.input.foldCueDrawerOnPhone();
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
