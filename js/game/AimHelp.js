import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch, isSnookered, canBeSnookered } from '../assist/EscapeSearch.js';
import { ThinkAhead } from '../assist/ThinkAhead.js';
import { LEAVE_JUDGE } from '../assist/ShotOdds.js';
import { tipLabel, escapeRoute, timesInTen } from '../assist/CoachAdvice.js';
import { ballName } from '../match/SnookerSpec.js';
import { leavesSnookered, isBreakOff, breakOffPlan } from '../assist/SnookerCoach.js';

// Snooker A key: the aimed ball's likeliest pots planned for position.
const SNOOKER_SHOTS = 3;
// The break-off's line starts on its spot in the D: a cue ball within 5 mm
// of it counts as there.
const BREAK_SPOT_TOL = 0.005;
/** The separator pool log lines use (an em dash) and the snooker ones' colon. */
const dash = snooker => snooker ? ':' : ' —';

/**
 * The aiming help keys. A: the best pot on the aimed ball, with the aim
 * snapped onto it and its line drawn; in 9-ball it also searches for the
 * tip and pace that leave the next ball, and on the snooker table it plans
 * the pot with position on the next ball on (ThinkAhead: after a red, the
 * colour by its points and the red it leaves), and at the break-off it sets
 * up the coach's break-off. When the ball you must hit is snookered (a
 * match, or practice 9-ball or snooker), A finds the way out instead. G:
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
        const snooker = gs.game.onSnooker;
        // The snooker break-off is no pot: A sets up the coach's break-off,
        // whatever ball is aimed at.
        if (snooker){
            const s = gs.coachPanel.context().snookerState;
            if (s && isBreakOff(gs.game, s.inHand)){
                this.breakOff(s.inHand);
                return;
            }
        }
        const ball = gs.aim.aimedBall();
        if (!ball) return;

        // 9-ball's search and the snooker plan pick their own pace for
        // position from the base pace.
        const rules = gs.matchManager.active ? gs.matchManager.rules : gs.rules;
        const nine = !!rules && rules.id === '9ball';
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

    /** Snooker break-off (SnookerCoach.breakOffPlan, the coach's): its spot
        in the D marked green and the cue ball's route drawn, the cue ball
        put on that spot when it is in hand (`inHand`), then the aim, side
        and pace. A cue ball not in hand stays put, and away from the spot
        the log says to move it there first. */
    breakOff(inHand){
        const gs = this.gs, game = gs.game, cue = game.cueball;
        const plan = breakOffPlan(game, { simulate: false });
        gs.shotLines.drawAdvice({ cuePath: plan.route, ghost: plan.contact });
        gs.shotLines.addZone(plan.spot, 0x00ff88, 0.05, 0.3);
        gs.shotLines.group.visible = true;
        const p = cue.mesh.position;
        if (Math.hypot(p.x - plan.spot.x, p.z - plan.spot.z) > BREAK_SPOT_TOL){
            if (!inHand){
                gs.ui.log('Break-off: it is played from the green ring in the D. Move the cue ball there ' +
                          'with Place Ball (P), then press A again');
                return;
            }
            cue.placeAt(plan.spot.x, plan.spot.z);
            if (!gs.matchManager.active) gs.lesson.recapture();
        }
        gs.aim.along(Math.atan2(-plan.dir.x, -plan.dir.z));
        gs.spinControl.setSpin(plan.x, 0);
        gs.ui.strengthBar.hint = plan.power;
        gs.ui.log(`Break-off: clip the outside of the end red, ${tipLabel(plan.x, 0, true)}, ` +
                  `power ~${Math.round(plan.power * 100)}%, back to baulk`);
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
