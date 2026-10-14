import { PositionSearch } from '../assist/PositionSearch.js';
import { LEAVE_JUDGE } from '../assist/ShotOdds.js';
import { tipLabel } from '../assist/CoachAdvice.js';

/**
 * The aiming help keys. A: the best pot on the aimed ball, with the aim
 * snapped onto it and its line drawn; in 9-ball it also searches for the
 * tip and pace that leave the next ball. G: the ghost ball for the pot being
 * lined up.
 */
class AimHelp {
    constructor(gameState){
        this.gs = gameState;
        // The 9-ball search in progress.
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
        ball. */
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

    /** Apply the search's answer: aim, tip and pace. Falls back to the plain
        pot at centre ball. */
    finishSearch(){
        const gs = this.gs;
        const s = this.search;
        this.search = null;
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

    /** One shadow run of the 9-ball search per frame. A shot cancels it. */
    update(){
        if (!this.search) return;
        if (!this.gs.canShoot) this.search = null;
        else if (!this.search.done) this.search.step();
        else this.finishSearch();
    }
}

export { AimHelp };
