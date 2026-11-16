import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch, isSnookered, canBeSnookered } from '../assist/EscapeSearch.js';
import { ThinkAhead } from '../assist/ThinkAhead.js';
import { LEAVE_JUDGE } from '../assist/ShotOdds.js';
import { tipLabel, escapeRoute, timesInTen } from '../assist/CoachAdvice.js';
import { ballName } from '../match/SnookerSpec.js';
import { leavesSnookered } from '../assist/SnookerCoach.js';

// Snooker A key: the aimed ball's likeliest pots planned for position.
const SNOOKER_SHOTS = 3;
/** The separator pool log lines use (an em dash) and the snooker ones' colon. */
const dash = snooker => snooker ? ':' : ' —';

/**
 * The aiming help keys. A: the best pot on the aimed ball, with the aim
 * snapped onto it and its line drawn; in 9-ball it also searches for the
 * tip and pace that leave the next ball, and on the snooker table it plans
 * the pot with position on the next ball on (ThinkAhead: after a red, the
 * colour by its points and the red it leaves). When the ball you must hit
 * is snookered (a match, or practice 9-ball or snooker), A finds the way
 * out instead. G: the ghost ball for the pot being lined up.
 */
class AimHelp {
    constructor(gameState){
        this.gs = gameState;
        // The 9-ball position search or snooker escape in progress.
        this.search = null;
    }

    /** G: flash the ghost ball for the pot being lined up (pocket read from
        the aim). With no pot, the button flashes red. */
    showGhostBall(){
        const gs = this.gs;
        const btn = document.getElementById('ghostBtn');
        const deny = () => {
            btn.classList.remove('deny');
            void btn.offsetWidth; // restart the animation
            btn.classList.add('deny');
        };
        if (!gs.canShoot) return deny();
        const ball = gs.aim.aimedBall();
        if (!ball) return deny();
        const angle = gs.game.aimAngle();
        const shot = gs.aimAssist.findIntended(ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
        if (!shot) return deny();
        gs.ghostBall.show(shot);
    }

    /** A: the best pot on the aimed ball, with the aim snapped onto it. In
        9-ball it also searches for the tip and pace that leave the next
        ball. With no pot and the ball snookered, the escape search. */
    recommend(){
        const gs = this.gs;
        if (!gs.canShoot) return;
        const ball = gs.aim.aimedBall();
        if (!ball) return;

        // 9-ball's search and the snooker plan pick their own pace for
        // position from the base pace.
        const rules = gs.matchManager.active ? gs.matchManager.rules : gs.rules;
        const nine = !!rules && rules.id === '9ball';
        const snooker = gs.game.onSnooker;
        const targets = snooker ? gs.adviceContext().targets : null;
        if (snooker && !targets.includes(ball)){
            gs.ui.log(`The ${ballName(ball.id)} is not on: aim at a ball you may hit first`);
            return;
        }
        gs.shotLines.clear();
        const shot = gs.aimAssist.recommend(ball, !nine && !snooker);
        if (!shot){
            // Snooker: a red hidden by other reds is no snooker (any red
            // will do), so only the rules' snooker on every ball on counts.
            const hidden = snooker ? leavesSnookered(gs.game, targets.map(b => b.id), {}) : isSnookered(gs.game, ball);
            if (canBeSnookered(gs.matchManager.active, rules) && hidden){
                this.startEscape(ball);
                return;
            }
            gs.ui.log(`No pot for the ${snooker ? ballName(ball.id) : `${ball.id} ball`}, not even a bank` +
                      `${dash(snooker)} aim near another ball`);
            return;
        }
        gs.shotLines.drawShot(shot);

        if (nine){
            this.startSearch(shot);
            return;
        }
        if (snooker){
            this.startPlan(ball);
            return;
        }

        gs.aim.along(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
        gs.ui.strengthBar.hint = shot.power;
        gs.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
    }

    /** Start the 9-ball search; a repeat press while it runs is ignored. */
    startSearch(shot){
        const gs = this.gs;
        if (this.search && !this.search.done) return;
        const ctx = gs.adviceContext();
        // Plan strokes the player's stick can play (any tip with no stick),
        // and leaves by the pot chances they offer, as the pro AI does.
        const elev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        this.search = new PositionSearch(gs.game, shot, ctx.nextFor(shot.ball), ctx.rules,
                                         PositionSearch.FULL, elev, LEAVE_JUDGE);
        gs.ui.log(`Working out the position on the ${shot.ball.id}…`);
    }

    /** Apply the 9-ball search's answer: aim, tip and pace. Falls back to
        the plain pot at centre ball. */
    finishSearch(s){
        const gs = this.gs;
        const best = s.best;
        if (!best){
            const shot = s.shot;
            gs.aim.along(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
            gs.spinControl.setSpin(0, 0);
            gs.ui.strengthBar.hint = shot.power;
            gs.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%, centre ball (no position found)`);
            return;
        }
        gs.aim.along(Math.atan2(-best.aimDir.x, -best.aimDir.z));
        gs.spinControl.setSpin(best.x, best.y);
        gs.ui.strengthBar.hint = best.power;
        // Finalists were re-run a tenth softer and harder; flag a pace that
        // only works on the number.
        const fragile = v => typeof v === 'number' && v <= -0.29;
        const pace = fragile(best.soft) && fragile(best.hard) ? ' — pace-critical, hit the tick'
                   : fragile(best.hard) ? ' — no harder than the tick'
                   : fragile(best.soft) ? ' — no softer than the tick' : '';
        gs.ui.log(`${best.label} — cut ${best.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                  tipLabel(best.x, best.y, false) + pace);
    }

    /** Snooker: plan the pot on `ball` with position for the next ball on
        (ThinkAhead from the aimed ball only, leaves judged as the 9-ball
        search judges them); a repeat press while it runs is ignored. */
    startPlan(ball){
        const gs = this.gs;
        if (this.search && !this.search.done) return;
        const elev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        this.search = new ThinkAhead(gs.advisor, gs.adviceContext(),
                                     { judge: LEAVE_JUDGE, shots: SNOOKER_SHOTS, userElev: elev, roots: [ball] });
        gs.ui.log(`Working out the position on the ${ballName(ball.id)}…`);
    }

    /** Apply the snooker plan: aim, tip and pace, the pot's lines and where
        the cue ball should stop; the log says what it is set up for. */
    finishPlan(t){
        const gs = this.gs;
        const best = t.best;
        if (!best){
            gs.ui.log('No pot with position found on that ball: aim at it and play it plainly, or try another');
            return;
        }
        const shot = best.shot;
        gs.aim.along(Math.atan2(-best.aimDir.x, -best.aimDir.z));
        gs.spinControl.setSpin(best.x, best.y);
        gs.ui.strengthBar.hint = best.power;
        gs.shotLines.clear();
        gs.shotLines.drawShot(shot);
        if (best.rest) gs.shotLines.addZone(best.rest, 0xffcc33);
        const next = best.plan.length ? best.plan[0].shot : null;
        gs.ui.log(`${shot.label}: cut ${shot.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                  tipLabel(best.x, best.y, true) +
                  (next ? `. Sets up the ${ballName(next.ball.id)} into the ${next.pocket.name}` : ''));
    }

    /** Start the escape search for `ball` (on the snooker table for every
        ball on: any of them is a legal first contact); a repeat press while
        it runs is ignored. */
    startEscape(ball){
        const gs = this.gs;
        if (this.search && !this.search.done) return;
        const ctx = gs.adviceContext();
        const snooker = gs.game.onSnooker;
        this.search = new EscapeSearch(gs.game, snooker ? ctx.targets : [ball], {
            legal: ctx.targets, rules: ctx.rules, opponents: ctx.opponents,
            userElev: gs.cueStick.enabled ? gs.cueStick.userElev : null,
        });
        gs.ui.log(snooker ? 'Snookered: looking for a way out…' : `The ${ball.id} is snookered — looking for a way out…`);
    }

    /** Apply the escape: aim, tip and pace, with its route drawn. */
    finishEscape(s){
        const gs = this.gs;
        const best = s.best;
        const snooker = gs.game.onSnooker;
        if (!best){
            gs.ui.log(`No way to reach ${snooker ? 'a ball on' : `the ${s.balls[0].id}`} found${dash(snooker)} ` +
                      'hit the safest ball you can and take the foul');
            return;
        }
        gs.aim.along(Math.atan2(-best.dir.x, -best.dir.z));
        gs.spinControl.setSpin(best.x, best.y);
        gs.ui.strengthBar.hint = best.power;
        gs.shotLines.drawEscape(best);
        const route = escapeRoute(best, snooker);
        gs.ui.log(`${route[0].toUpperCase()}${route.slice(1)}${dash(snooker)} power ~${Math.round(best.power * 100)}%, ` +
                  `${tipLabel(best.x, best.y, snooker)}. A legal hit ${timesInTen(best.chance)}`);
    }

    /** One step of a search per frame. A shot cancels it. */
    update(){
        const s = this.search;
        if (!s) return;
        if (!this.gs.canShoot) this.search = null;
        else if (!s.done) s.step();
        else {
            this.search = null;
            if (s instanceof EscapeSearch) this.finishEscape(s);
            else if (s instanceof ThinkAhead) this.finishPlan(s);
            else this.finishSearch(s);
        }
    }
}

export { AimHelp };
