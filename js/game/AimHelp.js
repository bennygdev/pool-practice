import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch, isSnookered } from '../assist/EscapeSearch.js';
import { LEAVE_JUDGE } from '../assist/ShotOdds.js';
import { tipLabel } from '../assist/CoachAdvice.js';
import { RAIL_X } from '../physics/tuning.js';

/** A cushion the cue ball meets at `p`, named as the coach names pockets:
    foot (the rack end) or head, left or right looking up from the head. */
function cushionName(p){
    if (Math.abs(p.x) === RAIL_X) return p.x > 0 ? 'foot cushion' : 'head cushion';
    return p.z > 0 ? 'right side cushion' : 'left side cushion';
}

/**
 * The aiming help keys. A: the best pot on the aimed ball, with the aim
 * snapped onto it and its line drawn; in 9-ball it also searches for the
 * tip and pace that leave the next ball. When the ball you must hit is
 * snookered (a match, or practice 9-ball), A finds the way out instead. G:
 * the ghost ball for the pot being lined up.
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

        // 9-ball's search picks its own pace for position from the base pace.
        const rules = gs.matchManager.active ? gs.matchManager.rules : gs.rules;
        const nine = !!rules && rules.id === '9ball';
        gs.shotLines.clear();
        const shot = gs.aimAssist.recommend(ball, !nine);
        if (!shot){
            // Only a game with a ball you must hit can snooker you.
            if ((gs.matchManager.active || nine) && isSnookered(gs.game, ball)){
                this.startEscape(ball);
                return;
            }
            gs.ui.log(`No pot for the ${ball.id} ball, not even a bank — aim near another ball`);
            return;
        }
        gs.shotLines.drawShot(shot);

        if (nine){
            this.startSearch(shot);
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
                  tipLabel(best.x, best.y) + pace);
    }

    /** Start the escape search for `ball`; a repeat press while it runs is
        ignored. */
    startEscape(ball){
        const gs = this.gs;
        if (this.search && !this.search.done) return;
        const ctx = gs.adviceContext();
        this.search = new EscapeSearch(gs.game, ball, {
            legal: ctx.targets, rules: ctx.rules, opponents: ctx.opponents,
            userElev: gs.cueStick.enabled ? gs.cueStick.userElev : null,
        });
        gs.ui.log(`The ${ball.id} is snookered — looking for a way out…`);
    }

    /** Apply the escape: aim, tip and pace, with its route drawn. */
    finishEscape(s){
        const gs = this.gs;
        const best = s.best;
        if (!best){
            gs.ui.log(`No way to reach the ${s.ball.id} found — hit the safest ball you can and take the foul`);
            return;
        }
        gs.aim.along(Math.atan2(-best.dir.x, -best.dir.z));
        gs.spinControl.setSpin(best.x, best.y);
        gs.ui.strengthBar.hint = best.power;
        gs.shotLines.drawEscape(best);
        const route = best.rails
            ? `Kick off the ${best.cushions.map(cushionName).join(', then the ')} onto the ${best.ball.id}`
            : `Clip the ${best.ball.id} past the ball in the way`;
        const tens = Math.round(best.chance * 10);
        const odds = tens >= 10 ? 'nearly every time' : `about ${tens} times in 10`;
        gs.ui.log(`${route} — power ~${Math.round(best.power * 100)}%, ${tipLabel(best.x, best.y)}. ` +
                  `A legal hit ${odds}`);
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
            else this.finishSearch(s);
        }
    }
}

export { AimHelp };
