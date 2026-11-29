import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch, isSnookered, canBeSnookered } from '../assist/EscapeSearch.js';
import { ThinkAhead } from '../assist/ThinkAhead.js';
import { RackPlan } from '../assist/RackPlan.js';
import { LEAVE_JUDGE, potChance } from '../assist/ShotOdds.js';
import { playableStroke } from '../physics/CueReach.js';
import { tipLabel, escapeRoute, hookedByJaw, timesInTen, safetyAdvice, coachSafety, shootRule } from '../assist/CoachAdvice.js';
import { ballName } from '../match/SnookerSpec.js';
import { leavesSnookered, isBreakOff, breakOffPlan } from '../assist/SnookerCoach.js';

// Snooker A key: the aimed ball's likeliest pots planned for position.
const SNOOKER_SHOTS = 3;
// Pool A key: the aimed ball's likeliest pots planned for position over the
// rest of the rack (RackPlan from that ball).
const POOL_SHOTS = 3;
// Pot first, by how easy the pot is. P is the plain pot's chance for a
// solid player (LEAVE_JUDGE; the snapped aim at the A key's natural pace,
// the tip where the player left it). An easy pot (P at least EASY_POT) may
// give up to EASY_GIVE of it for position, never below EASY_FLOOR; any
// other pot at most SINK_MARGIN (potFloor). Ben's design: the A key is
// first of all a sure pot.
const EASY_POT = 0.85, EASY_FLOOR = 0.80, EASY_GIVE = 0.10;
const SINK_MARGIN = 0.03;
// The shadow search on the planned pot: the full set of tips, side and
// paces, with the coach's preference for plain strokes (each unit of draw
// or follow costs a tenth of a ball, side twice that), so a fancier stroke
// must clearly earn its place. Its slow roll-outs run on the coarser step
// (ShadowSim): about a second a press on Billiards, where the game's own
// step throughout took twice as long and, measured on 30 run-out racks,
// ran out 22 of them against 21.
const POOL_SEARCH = { ...PositionSearch.FULL, plain: 0.1, plainSide: 0.2, sim: {} };
// The break-off's line starts on its spot in the D: a cue ball within 5 mm
// of it counts as there.
const BREAK_SPOT_TOL = 0.005;
/** The separator pool log lines use (an em dash) and the snooker ones' colon. */
const dash = snooker => snooker ? ':' : ' —';

/**
 * The aiming help keys. A: the best pot on the aimed ball, with the aim
 * snapped onto it and its line drawn. On the pool tables it then plans the
 * pot for position over the next balls, as a good player plans a run-out
 * (RackPlan from the aimed ball: the order of the rest of the rack, three
 * balls ahead, the stroke played out in the shadow physics), and sets the
 * aim, tip and pace it finds, never at much cost to the pot. In a match,
 * when the pot is too hard for the coach to take (or there is none), it
 * offers the coach's safety instead. On the snooker
 * table it plans the pot with position on the next ball on (ThinkAhead:
 * after a red, the colour by its points and the red it leaves), and at the
 * break-off it sets up the coach's break-off. When the ball you must hit is
 * snookered (a match, or practice 9-ball or snooker), A finds the way out
 * instead. G: the ghost ball for the pot being lined up.
 */
class AimHelp {
    constructor(gameState){
        this.gs = gameState;
        // The pool plan, snooker plan or escape in progress.
        this.search = null;
        // The pool plan's snapped pot (its fallback) and its chance.
        this.plain = null;
        this.plainP = 0;
        // A hard pot's offer of the coach's `safety`: a second press on
        // `ball` before any stroke (the cue ball and the ball still at
        // `cue` and `at`).
        this.offer = null;
        // The coach's safety being worked out (coachSafety) for a press on
        // `ball`: { search, ball, at, cue, hard } with `hard` the hard pot
        // ({ p }) it is weighed against, or null when there is no pot and
        // the safety is played as soon as it is found.
        this.safe = null;
    }

    /** G: flash the ghost ball for the pot being lined up (pocket read from
        the aim). With no pot, the button flashes red (and on a touch screen
        the log says so). */
    showGhostBall(){
        const gs = this.gs;
        const btn = document.getElementById('ghostBtn');
        const deny = () => {
            btn.classList.remove('deny');
            void btn.offsetWidth; // restart the animation
            btn.classList.add('deny');
            // On a touch screen the button is in the menu, which closes as
            // it is pressed, so the log says so instead.
            if (gs.touch.enabled) gs.ui.log('Ghost ball: no pot lined up to show it for');
        };
        if (!gs.canShoot) return deny();
        const ball = gs.aim.aimedBall();
        if (!ball) return deny();
        const angle = gs.game.aimAngle();
        const shot = gs.aimAssist.findIntended(ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
        if (!shot) return deny();
        gs.ghostBall.show(shot);
    }

    /** A: the best pot on the aimed ball, with the aim snapped onto it. On
        the pool tables it then plans that ball for position (startRun).
        With no pot and the ball snookered, the escape search; in a pool
        match with no pot, or on a second press after a hard pot's offer,
        the coach's safety. */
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
        // A pool plan or safety still working on another ball gives way to
        // this one.
        if (this.search instanceof RackPlan && this.plain.ball !== ball) this.search = null;
        if (this.safe && this.safe.ball !== ball) this.safe = null;
        // A second press on a hard pot's ball, before any stroke: the
        // safety. Any other press withdraws the offer.
        const offer = this.offer;
        this.offer = null;
        if (offer && offer.ball === ball && this.unmoved(offer)){
            this.playSafe(offer.safety);
            return;
        }
        // The safety for this ball is still being worked out: its answer
        // comes when it is done.
        if (this.safe){
            gs.ui.log('Still working out the coach\'s safety…');
            return;
        }

        const rules = gs.matchManager.active ? gs.matchManager.rules : gs.rules;
        const targets = snooker ? gs.adviceContext().targets : null;
        if (snooker && !targets.includes(ball)){
            gs.ui.log(`The ${ballName(ball.id)} is not on: aim at a ball you may hit first`);
            return;
        }
        gs.shotLines.clear();
        // The snooker plan picks its own pace for position from the base
        // pace; on the pool tables the snap suggests the natural pace.
        const shot = gs.aimAssist.recommend(ball, !snooker);
        if (!shot){
            // Snooker: a red hidden by other reds is no snooker (any red
            // will do), so only the rules' snooker on every ball on counts,
            // or a pocket's jaw hiding every ball on.
            const hidden = snooker
                ? leavesSnookered(gs.game, targets.map(b => b.id), {}) || hookedByJaw(gs.game, targets)
                : isSnookered(gs.game, ball);
            if (canBeSnookered(gs.matchManager.active, rules) && hidden){
                this.startEscape(ball);
                return;
            }
            // A pool match: the coach's safety, once it is worked out.
            if (!snooker && this.safetyAllowed(gs.adviceContext())){
                this.startSafety(ball, null);
                return;
            }
            this.noPot(ball);
            return;
        }
        gs.shotLines.drawShot(shot);

        if (snooker){
            this.startPlan(ball);
            return;
        }

        // Pool: the plain pot at once, then the plan for position.
        gs.aim.along(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
        gs.ui.strengthBar.hint = shot.power;
        gs.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
        this.startRun(shot);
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

    /** Pool: plan the pot on the aimed ball (`shot`, the snapped pot) with
        position for the balls after it, the way RackPlan plans the pro's
        run-out: its likeliest pots on that ball, three balls ahead, the last
        leave valued by the rest of the rack, then the planned pot played
        out in the shadow physics. Strokes the player's stick can play (any
        tip with no stick), none potting less surely than potFloor allows. A
        pot under the coach's shoot bar (shootRule) is hard: in a match the
        plan still runs, and when the coach's safety holds the opponent under
        its bar A offers it on a second press; in practice the plain pot
        stays. A repeat press on the same ball while the plan runs is
        ignored. */
    startRun(shot){
        const gs = this.gs, game = gs.game, cue = game.cueball;
        const s = this.search;
        if (s instanceof RackPlan && !s.done && this.plain && this.plain.ball === shot.ball) return;
        const ctx = gs.adviceContext();
        const userElev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        const st = playableStroke(game, cue.mesh.position, shot.aimDir, cue.spin.x, cue.spin.y, userElev);
        const p = potChance(shot, LEAVE_JUDGE, { pace: shot.power, x: st.x, y: st.y, elev: st.elev,
                                                 mode: game.mode }).p;
        const hard = p < shootRule(game.mode).shootP;
        if (hard && !this.safetyAllowed(ctx)){
            gs.ui.log(`A hard pot (${percent(p)}% for a solid player), so play it plainly`);
            return;
        }
        this.plain = shot;
        this.plainP = p;
        this.search = new RackPlan(gs.advisor, { ...ctx, rules: planRules(ctx) }, {
            judge: LEAVE_JUDGE, shots: POOL_SHOTS, search: POOL_SEARCH, userElev, roots: [shot.ball],
            minP: potFloor(p) });
        if (!hard){
            gs.ui.log('Working out the position for the next balls…');
            return;
        }
        // The coach plays safe on a hard pot when a safety holds the
        // opponent under its bar (safeGood); the A key offers the same once
        // it is worked out (finishSafety).
        this.startSafety(shot.ball, { p });
        gs.ui.log(`Pot chance ${percent(p)}%: working out the coach's safety…`);
    }

    /** Start working out the coach's safety (coachSafety: the coach's own
        search, so the panel shows the same one) for a press on `ball`;
        `hard` is the hard pot's { p }, or null with no pot. */
    startSafety(ball, hard){
        const gs = this.gs, ctx = gs.adviceContext();
        const userElev = gs.cueStick.enabled ? gs.cueStick.userElev : null;
        const b = ball.mesh.position, q = gs.game.cueball.mesh.position;
        this.safe = { search: coachSafety(gs.advisor, ctx, userElev), ball, hard,
                      at: { x: b.x, z: b.z }, cue: { x: q.x, z: q.z } };
        if (!hard) gs.ui.log(`No pot for the ${ball.id} ball: working out the coach's safety…`);
    }

    /** The coach's safety is worked out (`safe`, startSafety's). On a hard
        pot it is offered for a second press when it holds the opponent
        under the coach's bar; with no pot it is set up at once. */
    finishSafety(safe){
        const gs = this.gs;
        const advice = safetyAdvice(gs.advisor, safe.search);
        if (safe.hard){
            const p = safe.hard.p, good = shootRule(gs.game.mode).safeGood;
            if (advice && advice.leftChance < good){
                this.offer = { ball: safe.ball, at: safe.at, cue: safe.cue, safety: advice };
                gs.ui.log(`Pot chance ${percent(p)}%: the coach would play safe here. Press A again for the safety`);
            } else {
                gs.ui.log(`Pot chance ${percent(p)}%: a hard pot, but no safety leaves them under ${percent(good)}%, ` +
                          'so the coach would still go for it');
            }
            return;
        }
        if (!this.playSafe(advice)) this.noPot(safe.ball);
    }

    /** The log's word on a press that finds no pot on `ball` (and no
        safety to play). */
    noPot(ball){
        const snooker = this.gs.game.onSnooker;
        this.gs.ui.log(`No pot for the ${snooker ? ballName(ball.id) : `${ball.id} ball`}, not even a bank` +
                       `${dash(snooker)} aim near another ball`);
    }

    /** Does the coach's safety apply for advice context `ctx`: a match,
        not the break? */
    safetyAllowed(ctx){
        return !!ctx.matchPlay && !ctx.tableOpen;
    }

    /** Has nothing moved since `offer` was made (no stroke played)? */
    unmoved(offer){
        const b = offer.ball.mesh.position, q = this.gs.game.cueball.mesh.position;
        return !offer.ball.fallen && b.x === offer.at.x && b.z === offer.at.z &&
               q.x === offer.cue.x && q.z === offer.cue.z;
    }

    /** The coach's safety (`advice`, CoachAdvice.safetyAdvice): aim, tip
        and pace, its lines with where both balls end when it is played.
        False with none. */
    playSafe(advice){
        const gs = this.gs;
        if (!advice) return false;
        if (this.search instanceof RackPlan) this.search = null;
        gs.aim.along(Math.atan2(-advice.aimDir.x, -advice.aimDir.z));
        gs.spinControl.setSpin(advice.spinX || 0, advice.spinY || 0);
        gs.ui.strengthBar.hint = advice.power;
        gs.shotLines.drawAdvice(advice);
        gs.ui.log(advice.line);
        return true;
    }

    /** Apply the pool plan: aim, tip and pace, the pot's lines, where the
        cue ball should stop (and, fainter, where it should stop after the
        next ball); the log says what it sets up, and what the stroke gives
        up of the plain pot's chance to get there. With no stroke that both
        drops in the shadow physics and keeps the pot chance, the plain pot
        stays, with a warning when the strokes tried lose the game or
        scratch. */
    finishRun(plan){
        const gs = this.gs, game = gs.game;
        const best = plan.best;
        const p = best && potChance(best.shot, LEAVE_JUDGE, { pace: best.power, x: best.x, y: best.y,
                                                              elev: best.elev, mode: game.mode }).p;
        if (!best || !best.searched || p < plan.minP){
            const s = plan.search;
            const scratches = !best && s && !s.best && s.tried.some(t => t.potted && t.scratch);
            gs.ui.log(`${this.plain.label}: ` + (
                !best && plan.sankEight ? 'careful, the strokes the table tried on it sink the 8 too'
                : scratches ? 'careful, the strokes the table tried that pot it take the cue ball in too'
                : 'no stroke found that plays position and pots it as surely, so play the plain pot as aimed'));
            return;
        }
        const shot = best.shot;
        gs.aim.along(Math.atan2(-best.aimDir.x, -best.aimDir.z));
        gs.spinControl.setSpin(best.x, best.y);
        gs.ui.strengthBar.hint = best.power;
        gs.shotLines.clear();
        // The ghost ball where the searched aim meets the ball (the aim is
        // often corrected a hair off the ghost-ball line).
        const Q = shot.cuePath[0];
        const ghost = gs.aimAssist.ghostOn(Q, best.aimDir, shot.objectPath[0]) || shot.cuePath[1];
        gs.shotLines.drawShot({ ...shot, cuePath: [Q, ghost] });
        if (best.rest) gs.shotLines.addZone(best.rest, 0xffcc33);
        const next = best.plan[0];
        if (next && next.rest) gs.shotLines.addZone(next.rest, 0xdddddd, 0.12, 0.08);
        gs.ui.log(`${shot.label}: cut ${shot.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                  tipLabel(best.x, best.y, false) + paceNote(best) + tradeOff(p, this.plainP, best) + setsUp(best));
    }

    /** Snooker: plan the pot on `ball` with position for the next ball on
        (ThinkAhead from the aimed ball only, leaves judged for a solid
        player, LEAVE_JUDGE); a repeat press while it runs is ignored. */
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
        const jaw = hookedByJaw(gs.game, snooker ? ctx.targets : [ball]);
        gs.ui.log(snooker ? `${jaw ? 'Hooked by the jaw' : 'Snookered'}: looking for a way out…`
                  : jaw ? `The jaw blocks the ${ball.id} — looking for a way out…`
                  : `The ${ball.id} is snookered — looking for a way out…`);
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
        const route = escapeRoute(best, snooker, hookedByJaw(gs.game, s.balls));
        gs.ui.log(`${route[0].toUpperCase()}${route.slice(1)}${dash(snooker)} power ~${Math.round(best.power * 100)}%, ` +
                  `${tipLabel(best.x, best.y, snooker)}. A legal hit ${timesInTen(best.chance)}`);
    }

    /** One step of a search per frame, the coach's safety first. A shot
        cancels it, and starting to charge one cancels the pool plan and the
        safety, so the stroke never changes under the player (the plain pot
        stays). */
    update(){
        const safe = this.safe;
        if (safe){
            if (!this.gs.canShoot || this.gs.charging) this.safe = null;
            else if (!safe.search.done){
                safe.search.step();
                return;
            } else {
                this.safe = null;
                this.finishSafety(safe);
            }
        }
        const s = this.search;
        if (!s) return;
        if (!this.gs.canShoot || (this.gs.charging && s instanceof RackPlan)) this.search = null;
        else if (!s.done) s.step();
        else {
            this.search = null;
            if (s instanceof EscapeSearch) this.finishEscape(s);
            else if (s instanceof ThinkAhead) this.finishPlan(s);
            else this.finishRun(s);
        }
    }
}

/** The rules the pool plan follows for advice context `ctx`: a match's, and
    practice 9-ball's (the balls in number order). A practice rack of 8-ball
    has no groups (every ball is fair game, the 8 too), so like free practice
    it is planned with no rules: any ball after any other, three balls ahead,
    the last leave judged by the shots it offers. */
export function planRules(ctx){
    const rules = ctx.rules;
    return rules && (ctx.matchPlay || rules.id !== '8ball') ? rules : null;
}

/** The lowest pot chance the planned stroke may have, from the plain pot's
    `p` (both for a solid player): an easy pot may give up some of it for
    position, any other pot only a few points. */
export function potFloor(p){
    return p >= EASY_POT ? Math.max(EASY_FLOOR, p - EASY_GIVE) : Math.max(0, p - SINK_MARGIN);
}

/** A chance as a whole percentage. */
const percent = p => Math.round(p * 100);

/** ". Pots 88% (plain pot 95%) to get on the 4" when the planned stroke
    (chance `p`) gives up at least a point of the plain pot's (`plainP`). */
export function tradeOff(p, plainP, best){
    if (plainP - p < 0.01 || percent(p) >= percent(plainP)) return '';
    const next = best.plan && best.plan[0] && best.plan[0].shot;
    return `. Pots ${percent(p)}% (plain pot ${percent(plainP)}%)` + (next ? ` to get on the ${next.ball.id}` : '');
}

/** ". No harder than the tick" when the pace only works on the number: the
    stroke's finalist runs a tenth softer and harder (PositionSearch) missed,
    scratched or left nothing. */
export function paceNote(best){
    const fragile = v => typeof v === 'number' && v <= -0.29;
    return fragile(best.soft) && fragile(best.hard) ? '. The pace must be right: hit the tick'
         : fragile(best.hard) ? '. No harder than the tick'
         : fragile(best.soft) ? '. No softer than the tick' : '';
}

/** ". Sets up the 5 into the corner pocket, then the 3, then the 8": the
    next ball as planned, then the planned order after it (RackPlan.order). */
export function setsUp(best){
    const next = best.plan[0];
    if (!next || !next.shot) return '';
    return `. Sets up the ${next.shot.ball.id} into the ${next.shot.pocket.name}` +
           (best.order || []).slice(2, 4).map(id => `, then the ${id}`).join('');
}

export { AimHelp };
