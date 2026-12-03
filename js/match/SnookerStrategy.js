import { MAX_IMPULSE, MAX_TIP, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { ballCollision, squirtAngle } from '../physics/Cloth.js';
import { cueAt, spinVector, rest, traceToBall } from '../physics/ClothPath.js';
import { potChance, leaveValue, PACE_ERR_GAIN } from '../assist/ShotOdds.js';
import { ThinkAhead } from '../assist/ThinkAhead.js';
import { PositionSearch } from '../assist/PositionSearch.js';
import { EscapeSearch, jawHides } from '../assist/EscapeSearch.js';
import { BAULK_X, D_RADIUS, COLOURS, PINK, BLACK, isRed, isColour, valueOf } from './SnookerSpec.js';
import { isSnookered, touchingBalls, directPaths, effectiveSnookeringBalls } from './SnookerRules.js';
import { tableView } from './Rules.js';
import { SNOOKER_PROFILES } from './AILevels.js';
import { gauss } from './gauss.js';

/**
 * The AI's snooker (SnookerMatch's opponent), by its level (AILevels
 * SNOOKER_PROFILES): the break-off, which ball to pot and how, the colour
 * after a red, when to play safe and which safety, escapes from snookers,
 * laying snookers when behind, and the choices a player makes away from the
 * shot: after the opponent's foul, claiming the frame, conceding it.
 *
 * Words used: ball on, the ball the striker must hit first (a red, or after
 * a red the colour they nominate, then the colours in order); a safety, a
 * shot that pots nothing on purpose and leaves the opponent no easy pot; a
 * snooker, a leave where the opponent can't hit any ball on in a straight
 * line; touching ball, the cue ball at rest against a ball, which must be
 * played away from without moving it (a push stroke is a foul); free ball,
 * after a foul that leaves the next player snookered, any ball they
 * nominate counts as the ball on.
 *
 * Most turns are worked out over several frames (SnookerThink), a few
 * milliseconds at a time, so the game keeps drawing while the AI sights
 * its shot.
 *
 * The weights and limits below are this game's own estimates, tuned in
 * AI-against-AI frames (test/ai.browser.js snookerFrames), not measured
 * from players.
 */

const D = () => 2 * Ball.RADIUS;
const STILL = { x: 0, y: 0, z: 0 };
const DEG = Math.PI / 180;

// The opponent a safety is judged against: a sound club player on this
// table (about the hard level's stroke), so a long pot reads as the 20-40%
// chance it is for them. A safety that leaves the opponent snookered is
// worth this much pot chance less again (they can still escape and leave
// something).
const OPP_JUDGE = { aimErrDeg: 0.07, powerErr: 0.05, tipErr: 0.04 };
const SNOOKER_BONUS = 0.15;
// Needing snookers, a leave that snookers the opponent goes ahead of any
// other in the quick ranking.
const SNOOKER_FIRST = 10;
// Safety strokes tried on each ball on: lines passing this far from its
// centre in ball widths (0 full ball, 1 would just miss), either side, and
// these paces (share of a full stroke). Each level keeps only the lines its
// aim can be sure to hit (CONTACT_SIGMAS standard deviations of its line at
// the contact still on the ball).
const SAFETY_LINES = [0, 0.35, 0.6, 0.8, 0.9, 0.95];
const SAFETY_PACES = [0.08, 0.12, 0.16, 0.21, 0.27, 0.35, 0.45];
const CONTACT_SIGMAS = 2.5;
// A cue ball left this close to a pocket risks going in; an opponent's ball
// left this close to a pocket is a sitter for them.
const POCKET_RISK = 0.15;
const SITTER = 0.15;
// Away from a touching ball the stroke must leave at least this angle past
// square (degrees), plus three standard deviations of the level's aim, so
// it never pushes the ball (rule 8; a push stroke, def. 19). In this
// game's physics a stroke 3-4 degrees past square can still drag the
// touching ball (seen in a lab of staged touching balls), so the margin
// is wide.
const AWAY_MARGIN_DEG = 10;
// Soft strokes: away from a touching ball, a last resort hit, and a sure
// contact (CONTACT_POWER plus CONTACT_PER_M a metre to the ball: it reaches
// the ball and rolls on at the weakest level's power error).
const AWAY_POWER = 0.15;
const SOFT_POWER = 0.3;
const CONTACT_POWER = 0.12, CONTACT_PER_M = 0.06;
// A beginner with nothing to pot just hits a red, about this firmly.
const HIT_POWER = 0.45;
// The lines sure contact tries, fullest first, either side.
const CONTACT_OFFSETS = [0, 0.2, -0.2, 0.4, -0.4, 0.6, -0.6];
// 'easiest' choosers weigh a colour's chance by this much of its value (a
// club player takes the easy colour, a little drawn by the points).
const VALUE_PULL = 0.25;
// 'random' picks among this many of the likeliest pots; when even the best
// is under HOPELESS.p it hits a ball on instead, HOPELESS.skip of the time
// (a beginner sees no pot and just hits a red).
const HOPELESS = { p: 0.08, skip: 0.7 };
const RANDOM_FROM = 2;
// 'think' keeps the colours worth at least this share of the best colour's
// chance times its value for the plan (the plan then picks by position).
const COLOUR_KEEP = 0.6;
// Needing snookers, only a pot this likely beats laying one.
const SNOOKER_SHOOT_P = 0.8;
// Spots across the D (just behind the baulk line) a foul choice weighs
// when the cue ball is in hand.
const IN_HAND_LOOK = [-0.25, -0.12, 0, 0.12, 0.25];
// The thinking levels' shadow search on the pot they plan ('quick'): the
// pool AI's quick set with the coach's preference for plain strokes, each
// stroke simulated at the coarse rate, one a frame.
const QUICK_SEARCH = { ...PositionSearch.QUICK, plain: 0.1, plainSide: 0.2 };
// Work the AI does in one frame while it sights the shot (ms).
const STEP_BUDGET_MS = 10;

/** The table's six pockets, as AimAssist has them. */
const pocketsOf = game => game.gameState.aimAssist.pockets;

/** σ (degrees) of a stroke's line at `pace`: the level's aim error grown
    with pace, as AIPlayer.applyError plays it. */
function aimSigmaDeg(profile, pace){
    return profile.aimErrDeg * (1 + PACE_ERR_GAIN * Math.min(1, pace));
}

/** Rotate unit vector `u` by `a` radians. */
function turn(u, a){
    const c = Math.cos(a), s = Math.sin(a);
    return { x: u.x * c - u.z * s, z: u.x * s + u.z * c };
}

const other = who => who === 'player' ? 'ai' : 'player';

class SnookerStrategy {
    constructor(strategy){
        this.strategy = strategy;
    }

    get game(){ return this.strategy.game; }
    get advisor(){ return this.strategy.advisor; }
    get profile(){ return this.strategy.profile; }

    /** The level's snooker settings (a pool profile handed in by a test
        plays medium's). */
    get snk(){
        return this.profile.snooker || SNOOKER_PROFILES.medium.snooker;
    }

    /** The error the level believes it has (its pot chances). */
    get self(){
        const b = this.snk.belief || 1, p = this.profile;
        return { aimErrDeg: p.aimErrDeg * b, powerErr: p.powerErr * b, tipErr: p.tipErr * b,
                 eyeErr: (p.eyeErr || 0) * b, farErr: (p.farErr || 0) * b };
    }

    /* ---------- The turn ---------- */

    /** The plan for this stroke. `ctx` is SnookerMatch.aiContext(): the
        balls on less any the cue ball rests against, the opponent's balls
        on, nextFor, the rules and `snooker` { breakOff, awayFrom, missed,
        who }. Never null. A plan with `think` set stands in while the turn
        is worked out over the next frames: AIPlayer steps it and plays its
        result(). */
    plan(ctx){
        const { breakOff, awayFrom, missed } = ctx.snooker;
        this.ctx = ctx;
        this.snookered = false;
        this.who = ctx.snooker.who || 'ai';
        this.touch = this.touchingDirs();
        const targets = ctx.targets.filter(b => !b.fallen && b.onTable);
        if (breakOff && !missed){
            const plan = this.breakOffPlan(targets);
            if (plan) return plan;
        }
        if (awayFrom) return this.awayPlan(awayFrom);
        if (!targets.length) return this.softShot([]);

        // Replaying after a foul and a miss: a ball on in view is hit for
        // sure first (three misses with a full ball in view lose the
        // frame). The thinking levels trust their stroke unless warned.
        if (missed){
            const seq = ctx.rules.missSeq;
            const warned = !!(seq && seq.warned);
            if ((this.snk.pick !== 'think' || warned) && this.inView(targets)){
                const plan = this.safeContact(targets);
                if (plan) return plan;
            }
        }

        // Snookered (no ball on hittable at both edges): with some part of
        // one in view the normal choice plays at it (a miss there is called
        // whatever the reason). With none in view: resting against a ball
        // on, it rolls away from it, no penalty for hitting nothing (rule
        // 8(c)(i)); else the escape.
        this.snookered = this.snookeredOn(targets);
        if (this.snookered && !this.inView(targets)){
            const on = this.touchingOn();
            if (on) return this.awayPlan(on);
            return this.thinking(this.escapeFlow(targets), this.softShot(targets));
        }
        if (this.snk.pick === 'random'){
            const pot = this.randomPot(targets);
            if (pot) return pot;
        }
        const stand = this.standIn(targets);
        return this.thinking(this.turnFlow(ctx, targets), stand);
    }

    /** A plan whose turn `flow` (a generator, see SnookerThink) works out
        over the next frames, `stand` showing meanwhile. */
    thinking(flow, stand){
        return { ...stand, think: new SnookerThink(this, flow) };
    }

    /** What stands in while the turn is thought out: the likeliest pot (its
        ball shows as nominated), else a soft hit. */
    standIn(targets){
        const e = this.easiest(targets, 0, false);
        return e ? this.potPlan(e.shot, { x: 0, y: 0, power: e.shot.power }) : this.softShot(targets);
    }

    /** Snookers the AI needs to win (0 when the points left cover it). */
    snookersNeeded(){
        const rules = this.ctx.rules;
        return rules.snookersRequired(this.who, tableView(this.game.balls));
    }

    /** The turn by level (a generator for SnookerThink): pot, or play
        safe. */
    *turnFlow(ctx, targets){
        const snk = this.snk;
        if (snk.pick === 'random') return yield* this.noPotFlow(targets, ctx.opponents, 0);
        const needs = snk.laySnookers ? this.snookersNeeded() : 0;
        const shootP = needs ? Math.max(snk.shootP, SNOOKER_SHOOT_P) : snk.shootP;

        // The likeliest pot by the level's own reckoning, the colours
        // weighed a little by value.
        const easiest = this.easiest(targets, needs);
        yield;
        let safe = null;
        if (!easiest || easiest.p < shootP){
            safe = yield* this.safetyFlow(targets, ctx.opponents, needs);
            if (safe && (!easiest || safe.oppP < Math.min(snk.safeGood, easiest.p))) return safe.plan;
            if (!easiest) return safe ? safe.plan : yield* this.lastResort(targets);
        }

        if (snk.pick === 'easiest' || this.touch.length){
            // The level's own position play (ShotAdvisor.choosePosition:
            // 'safe' only keeps the cue ball out of the pockets, 'analytic'
            // looks for a shot on the next ball), or with a ball touching,
            // the thinking levels judge the leave directly (the plan below
            // can't keep its stroke away from the ball).
            const style = snk.pick === 'think' ? 'analytic' : snk.position || 'safe';
            const pos = this.advisor.choosePosition(easiest.shot, targets, style, this.nextFor(easiest.shot.ball),
                                                    snk.judge || null);
            const plan = this.potPlan(easiest.shot, pos);
            if (this.awayOk(plan.dir, pos.power, pos.x)) return plan;
            return safe ? safe.plan : yield* this.noPotFlow(targets, ctx.opponents, needs);
        }

        // Think the break three balls ahead (ThinkAhead: points, colours
        // back on their spots, a free ball worth the ball on), starting from
        // `roots`, then shoot or play safe on the stroke it settles on.
        const roots = this.rootTargets(targets, needs);
        const think = new ThinkAhead(this.advisor, { targets, nextFor: b => this.nextFor(b), rules: ctx.rules },
                                     { judge: snk.judge, shots: snk.shots, minP: 0, userElev: 0, roots,
                                       search: snk.search === 'quick' ? QUICK_SEARCH : null });
        yield 'frame';
        while (think.step()) yield 'frame';
        const best = think.best;
        if (!best) return safe ? safe.plan : yield* this.noPotFlow(targets, ctx.opponents, needs);
        const p = potChance(best.shot, this.self, { pace: best.power, x: best.x, y: best.y, elev: best.elev,
                                                    mode: this.game.mode, searched: best.searched }).p;
        const plan = this.potPlan(best.shot, { x: best.x, y: best.y, power: best.power });
        plan.dir = { x: best.aimDir.x, z: best.aimDir.z };
        // A stroke that would push a touching ball is no option.
        if (!this.awayOk(plan.dir, best.power, best.x)){
            return safe ? safe.plan : yield* this.noPotFlow(targets, ctx.opponents, needs);
        }
        if (p < shootP){
            if (!safe) safe = yield* this.safetyFlow(targets, ctx.opponents, needs);
            if (safe && safe.oppP < Math.min(snk.safeGood, p)) return safe.plan;
        }
        return plan;
    }

    /** Nothing worth potting: a safety (easy sometimes just hits a red),
        else a sure contact, the escape when snookered, or a soft hit. */
    *noPotFlow(targets, opponents, needs){
        if (!this.profile.sprayChance || Math.random() >= this.profile.sprayChance){
            const safe = yield* this.safetyFlow(targets, opponents, needs);
            if (safe) return safe.plan;
        } else {
            const hit = this.safeContact(targets, HIT_POWER);
            if (hit) return { ...hit, kind: 'hit' };
        }
        return yield* this.lastResort(targets);
    }

    /** A sure contact on a ball on in view, else the escape when snookered
        (or hooked by a jaw, the cue ball in a pocket mouth: no snooker by
        the rules, but no straight line either), else a soft hit at the
        nearest ball on. */
    *lastResort(targets){
        const contact = this.safeContact(targets);
        if (contact) return contact;
        if (this.snookered || this.snookeredOn(targets) ||
            (targets.length && targets.every(b => jawHides(this.game, b)))) return yield* this.escapeFlow(targets);
        return this.softShot(targets);
    }

    /** The plan for pot `shot` played with `pos` ({ x, y, power }). */
    potPlan(shot, pos){
        return { kind: 'pot', dir: { x: shot.aimDir.x, z: shot.aimDir.z }, impulse: pos.power * MAX_IMPULSE,
                 errMult: 1, spinX: pos.x || 0, spinY: pos.y || 0, shot };
    }

    /** What is on after potting `ball` in the planned run: a colour after a
        red (or a free ball, which counts as one while reds are left), a red
        after a colour while reds are left (planned pots are off the table),
        and in the colours the next one in order, or the colour on again
        after a free ball (it comes back on its spot). */
    nextFor(ball){
        const balls = this.game.balls.filter(b => b.id > 0 && b.onTable && !b.fallen && b !== ball);
        const reds = balls.filter(b => isRed(b.id));
        const on = this.ctx.rules.ballOn(this.who, tableView(this.game.balls));
        const free = this.isFree(ball);
        if (on.phase === 'colours'){
            if (free) return balls.filter(b => on.ids.includes(b.id));
            const next = COLOURS[COLOURS.indexOf(ball.id) + 1];
            return balls.filter(b => b.id === next);
        }
        if (isRed(ball.id) || free) return balls.filter(b => isColour(b.id));
        return reds.length ? reds : balls.filter(b => b.id === COLOURS[0]);
    }

    /** The pots on `balls` the stroke can play away from a touching ball,
        each with the level's pot chance; banks for the thinking levels. */
    shotsOn(balls, banks = this.snk.pick === 'think'){
        const assist = this.advisor.assist, mode = this.game.mode;
        return assist.candidates(balls, banks)
            .filter(s => this.awayOk(s.aimDir, s.power))
            .map(s => ({ shot: s, p: potChance(s, this.self, { pace: s.power, mode, searched: false }).p }));
    }

    /** The likeliest pot, a colour's chance weighed a little by its value
        (needing snookers, by its value fully: only the black and pink keep
        the gap), or null. */
    easiest(targets, needs = 0, banks = undefined){
        let best = null;
        for (const c of this.shotsOn(targets, banks)){
            const v = valueOf(c.shot.ball.id);
            const w = !isColour(c.shot.ball.id) ? 1 : needs ? v / 7 : 1 - VALUE_PULL + VALUE_PULL * v / 7;
            const score = c.p * w;
            if (!best || score > best.score) best = { ...c, score };
        }
        return best;
    }

    /** The balls the plan starts on: on a colour, those worth at least
        COLOUR_KEEP of the best colour's chance times its value (the plan
        then chooses among them by position); a red, any red. */
    rootTargets(targets, needs){
        if (!targets.some(b => isColour(b.id)) || targets.some(b => isRed(b.id))) return targets;
        const worth = new Map();
        for (const c of this.shotsOn(targets)){
            const id = c.shot.ball.id;
            const w = c.p * valueOf(id) * (needs ? valueOf(id) : 1);
            if (w > (worth.get(id) || 0)) worth.set(id, w);
        }
        const top = Math.max(0, ...worth.values());
        const keep = targets.filter(b => (worth.get(b.id) || 0) >= COLOUR_KEEP * top && top > 0);
        return keep.length ? keep : targets;
    }

    /** Easy: any of the few pots that look on to it (its RANDOM_FROM
        likeliest, whatever the ball's value), centre ball at the natural
        pace; when even the best is a long shot (HOPELESS) it usually just
        hits a ball on instead (null: the caller's no-pot play). */
    randomPot(targets){
        const shots = this.shotsOn(targets, false).sort((a, b) => b.p - a.p).slice(0, RANDOM_FROM);
        if (!shots.length) return null;
        if (shots[0].p < HOPELESS.p && Math.random() < HOPELESS.skip) return null;
        const s = shots[(Math.random() * shots.length) | 0].shot;
        return this.potPlan(s, { x: 0, y: 0, power: s.power });
    }

    /* ---------- Safeties ---------- */

    /** Safety strokes on `targets`: lines from full ball to thin on each
        ball on the cue ball can reach straight, at a few paces, both balls
        run out on the cloth (other balls ignored). The level only plays the
        lines it can be sure to hit. Each with a quick score `h` (higher is
        safer): how far the cue ball ends from the nearest of the
        opponent's balls on, more on a cushion, less by a pocket or leaving
        a ball over one. */
    safetyCandidates(targets, opponents){
        const game = this.game, assist = this.advisor.assist, cue = game.cueball;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const Dd = D(), mouths = Table.mouths(game.mode), pockets = pocketsOf(game);
        const oppIds = new Set(opponents.map(b => b.id));
        const opp = opponents.filter(b => !b.fallen).map(b => ({ id: b.id, x: b.mesh.position.x, z: b.mesh.position.z }));
        const out = [];
        for (const ball of targets){
            if (ball.fallen) continue;
            const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
            const dx = C.x - Q.x, dz = C.z - Q.z, d = Math.hypot(dx, dz);
            if (d < Dd + 0.01) continue;
            const u = { x: dx / d, z: dz / d };
            for (const line of SAFETY_LINES){
                for (const sgn of line ? [1, -1] : [1]){
                    const off = line * sgn;
                    const a = Math.asin(Math.min(1, off * Dd / d));
                    const dir = turn(u, a);
                    const reach = d * Math.cos(a) - Math.sqrt(Math.max(0, Dd * Dd - d * d * Math.sin(a) ** 2));
                    if (assist.cueBlocked(Q, dir, reach, [cue, ball])) continue;
                    const G = { x: Q.x + dir.x * reach, z: Q.z + dir.z * reach };
                    for (const pace of SAFETY_PACES){
                        // The line must stay on the ball through the level's error.
                        const slack = (1 - Math.abs(off)) * Dd;
                        if (slack < CONTACT_SIGMAS * aimSigmaDeg(this.profile, pace) * this.profile.safetyErrMult * DEG * reach) continue;
                        if (!this.awayOk(dir, pace)) continue;
                        const at = cueAt(pace * MAX_IMPULSE, { x: 0, y: 0 }, reach);
                        if (!at || at.v < 0.05) continue;
                        const hit = ballCollision(G, { x: dir.x * at.v, y: 0, z: dir.z * at.v },
                                                  spinVector(dir.x, dir.z, at.wR), C, STILL, STILL);
                        if (!hit) continue;
                        const cu = rest(G, hit.v1, hit.w1, mouths);
                        const ob = rest(C, hit.v2, hit.w2, mouths);
                        if (cu.pocketed || ob.pocketed) continue;
                        let near = Infinity;
                        for (const o of opp){
                            const p = o.id === ball.id ? ob : o;
                            near = Math.min(near, Math.hypot(p.x - cu.x, p.z - cu.z));
                        }
                        let h = Math.min(near, 2.5);
                        if (Math.abs(cu.x) > RAIL_X - 0.04 || Math.abs(cu.z) > RAIL_Z - 0.04) h += 0.3;
                        for (const p of pockets){
                            if (Math.hypot(cu.x - p.x, cu.z - p.z) < POCKET_RISK) h -= 1;
                            if (oppIds.has(ball.id) && Math.hypot(ob.x - p.x, ob.z - p.z) < SITTER) h -= 1;
                        }
                        out.push({ kind: 'safety', ball, dir, impulse: pace * MAX_IMPULSE, errMult: this.profile.safetyErrMult,
                                   spinX: 0, spinY: 0, cueRest: { x: cu.x, z: cu.z }, objRest: { x: ob.x, z: ob.z },
                                   cuePath: [Q, G], cueAfter: { at: G, v: hit.v1, w: hit.w1 }, h });
                    }
                }
            }
        }
        return out;
    }

    /** The positions after safety `c` (both balls where it sends them). */
    leavePositions(c){
        const positions = this.game.positions();
        positions[0] = { ...c.cueRest };
        positions[c.ball.id] = { ...c.objRest };
        return positions;
    }

    /** The table the opponent finds after safety `c`: their best pot chance
        and whether they are snookered. */
    judgeLeave(c, opponents){
        const game = this.game;
        const positions = this.leavePositions(c);
        const oppIds = opponents.filter(b => positions[b.id]).map(b => b.id);
        const snookered = oppIds.length > 0 && isSnookered(positions, oppIds);
        const cue = game.cueball.mesh.position, obj = c.ball.mesh.position;
        const sc = cue.clone(), so = obj.clone();
        cue.set(c.cueRest.x, Ball.RADIUS, c.cueRest.z);
        obj.set(c.objRest.x, Ball.RADIUS, c.objRest.z);
        let oppP;
        try { oppP = this.oppChance(opponents, c.cueRest); }
        finally { cue.copy(sc); obj.copy(so); }
        return { oppP, snookered };
    }

    /** The opponent's best pot chance from `cue` (meshes already placed). */
    oppChance(opponents, cue){
        const left = leaveValue(this.game, opponents.filter(b => !b.fallen), cue, OPP_JUDGE);
        return left.best ? left.best.p : 0;
    }

    /** How good a judged leave is for the AI (lower is better): the
        opponent's pot chance, less for a snooker, and needing snookers a
        snooker first of all. */
    leaveCost({ oppP, snookered }, needs){
        if (needs) return snookered ? oppP - 1 : oppP;
        return snookered ? oppP - SNOOKER_BONUS : oppP;
    }

    /** Is `ball` a free ball the AI nominates (not one of its real balls
        on)? */
    isFree(ball){
        const rules = this.ctx.rules;
        if (!rules.freeBall || rules.striker !== this.who) return false;
        return !rules.ballOn(this.who, tableView(this.game.balls)).ids.includes(ball.id);
    }

    /** Would safety `c`, played off a free ball, leave the opponent
        snookered behind it? The referee calls that a foul unless only the
        pink and black are left (rule 12(b)(ii)). */
    freeBallFoul(c, opponents){
        if (!this.isFree(c.ball)) return false;
        const up = this.game.balls.filter(b => b.id > 0 && b.onTable && !b.fallen).map(b => b.id);
        if (up.length === 2 && up.includes(PINK) && up.includes(BLACK)) return false;
        const ids = opponents.filter(b => !b.fallen).map(b => b.id);
        return ids.length > 0 && effectiveSnookeringBalls(this.leavePositions(c), ids).includes(c.ball.id);
    }

    /** Does the cue ball, after safety `c`'s contact, run into another ball
        before it stops (so the leave can't be read from the cloth alone)? */
    kisses(c){
        const others = this.game.balls
            .filter(b => b !== this.game.cueball && b !== c.ball && b.onTable && !b.fallen)
            .map(b => ({ x: b.mesh.position.x, z: b.mesh.position.z, ball: b }));
        const { at, v, w } = c.cueAfter;
        return traceToBall(at, v, w, others, Table.mouths(this.game.mode), 6).end === 'ball';
    }

    /** The level's safety, worked out over frames (a generator): the
        candidates ball by ball, the `safeties` best by the quick score
        judged by what they leave (with `safeties` 0, its `safetyPool` best
        by the quick score alone, as a club player judges by eye), one of
        its `safetyPool` best. A free-ball safety that would snooker the
        opponent behind it is never played; `checkPath` (hard, pro) drops
        those whose cue ball would run into another ball. Returns { plan,
        oppP, snookered } or null. */
    *safetyFlow(targets, opponents, needs = 0){
        const snk = this.snk, profile = this.profile;
        let cands = [];
        for (const ball of targets){
            cands.push(...this.safetyCandidates([ball], opponents));
            yield;
        }
        cands = cands.filter(c => !this.freeBallFoul(c, opponents));
        if (!cands.length) return null;
        if (needs){
            // Needing snookers: the leaves that snooker the opponent first.
            const oppIds = opponents.filter(b => !b.fallen).map(b => b.id);
            for (const c of cands){
                if (oppIds.length && isSnookered(this.leavePositions(c), oppIds)) c.h += SNOOKER_FIRST;
                yield;
            }
        }
        cands.sort((a, b) => b.h - a.h);
        const count = snk.safeties || profile.safetyPool || 1;
        const judged = [];
        for (const c of cands){
            if (judged.length >= count) break;
            if (snk.checkPath && this.kisses(c)) continue;
            const j = snk.safeties ? this.judgeLeave(c, opponents) : { oppP: Math.max(0, 1 - c.h), snookered: false };
            judged.push({ c, ...j, cost: this.leaveCost(j, needs) });
            yield;
        }
        if (!judged.length) return null;
        judged.sort((a, b) => a.cost - b.cost);
        const pool = judged.slice(0, Math.min(profile.safetyPool || 1, judged.length));
        const pick = pool[(Math.random() * pool.length) | 0];
        return { plan: pick.c, oppP: pick.oppP, snookered: pick.snookered };
    }

    /* ---------- Snookered ---------- */

    /** Snookered on every ball on (the rules' test: balls on never block
        each other). */
    snookeredOn(targets){
        return isSnookered(this.game.positions(), targets.map(b => b.id));
    }

    /** Is some part of a ball on in a straight line's view? */
    inView(targets){
        return directPaths(this.game.positions(), targets.map(b => b.id)).clear;
    }

    /** The escape (a generator): the escape search through up to the
        level's cushions (EscapeSearch: a sure hit on a ball on first, and
        for the thinking levels what each route leaves). Its best route the
        stroke can play away from a touching ball is played, its line
        misjudged by the level's `escape.errDeg`; the ball it reaches is the
        one nominated, and the referee takes the stroke as a good attempt.
        With no route, the soft hit (no escape found off three cushions:
        nothing could be done, so no miss). A level that doesn't see the way
        out (escape.chance) plays the soft hit straight away. */
    *escapeFlow(targets){
        const profile = this.profile, foul = this.softShot(targets);
        if (profile.escape.chance < 1 && Math.random() >= profile.escape.chance) return foul;
        const weighs = this.snk.pick === 'think';
        const search = new EscapeSearch(this.game, targets, {
            legal: targets, rules: this.ctx.rules, opponents: weighs ? this.ctx.opponents : [],
            userElev: 0, maxRails: profile.escape.rails,
        });
        yield 'frame';
        while (search.step()) yield 'frame';
        if (!search.best) return search.maxRails >= 3 ? { ...foul, noEscape: true } : foul;
        // The search's own pick, then the rest of its legal routes, surest
        // first: the first the cue can play away from a touching ball.
        const routes = [search.best,
            ...search.routes.filter(r => r.legal)
                .sort((a, b) => b.hitChance - a.hitChance || a.oppP - b.oppP)
                .map(r => ({ ball: r.ball, power: r.power, ...search.stroke(r.theta) }))];
        const route = routes.find(r => this.awayOk(r.dir, r.power, r.x));
        if (!route) return foul;
        const miss = gauss() * profile.escape.errDeg * DEG;
        return { kind: 'escape', ball: route.ball, escapeBall: route.ball, dir: turn(route.dir, miss),
                 impulse: route.power * MAX_IMPULSE, errMult: 1, spinX: route.x, spinY: route.y };
    }

    /* ---------- Touching ball ---------- */

    /** Unit vectors from the cue ball to each ball it rests against. */
    touchingDirs(){
        const pos = this.game.positions();
        const cue = pos[0];
        if (!cue) return [];
        return touchingBalls(pos).map(id => {
            const p = pos[id], dx = p.x - cue.x, dz = p.z - cue.z, d = Math.hypot(dx, dz) || 1;
            return { id, x: dx / d, z: dz / d };
        });
    }

    /** A ball on (with a free ball, any ball) the cue ball rests against,
        or null. */
    touchingOn(){
        if (!this.touch.length) return null;
        const on = new Set(this.ctx.rules.targets(this.who, tableView(this.game.balls)));
        const t = this.touch.find(t => on.has(t.id));
        return t ? this.game.balls.find(b => b.id === t.id) : null;
    }

    /** Does a stroke along `dir` (at `pace`, side `x`) leave every touching
        ball behind, by AWAY_MARGIN_DEG plus three standard deviations of
        the level's aim and the side's squirt? */
    awayOk(dir, pace = 0.5, x = 0){
        if (!this.touch || !this.touch.length) return true;
        const margin = (AWAY_MARGIN_DEG + 3 * aimSigmaDeg(this.profile, pace)) * DEG
                     + Math.abs(squirtAngle(x * MAX_TIP));
        const lim = -Math.sin(margin);
        return this.touch.every(t => dir.x * t.x + dir.z * t.z <= lim);
    }

    /** Softly away from the touching balls (`ball` among them): straight
        away from them all together, the line clear of each. */
    awayPlan(ball){
        const dirs = this.touch.length ? this.touch : [];
        let sx = 0, sz = 0;
        for (const t of dirs){ sx -= t.x; sz -= t.z; }
        if (!dirs.length){
            const cue = this.game.cueball.mesh.position, p = ball.mesh.position;
            sx = cue.x - p.x; sz = cue.z - p.z;
        }
        let best = null;
        const base = Math.atan2(sz, sx);
        for (let k = 0; k <= 36; k++){
            const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 5 * DEG;
            const dir = { x: Math.cos(a), z: Math.sin(a) };
            const worst = Math.max(...dirs.map(t => dir.x * t.x + dir.z * t.z), -1);
            if (!best || worst < best.worst) best = { dir, worst };
            if (this.awayOk(dir, AWAY_POWER)) break;
        }
        return { kind: 'away', ball, dir: best.dir, impulse: AWAY_POWER * MAX_IMPULSE, errMult: 1, spinX: 0, spinY: 0 };
    }

    /* ---------- Contact and last resorts ---------- */

    /** A hit on the nearest ball on a straight line reaches clear of every
        ball not on: full ball if that line is clear, else the fullest clear
        contact; `power` given or just enough to reach it and roll on. Null
        when none shows. */
    safeContact(targets, power = null){
        const cue = this.game.cueball, assist = this.advisor.assist;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const Dd = D();
        let best = null;
        for (const b of targets){
            if (b.fallen) continue;
            const dx = b.mesh.position.x - Q.x, dz = b.mesh.position.z - Q.z, d = Math.hypot(dx, dz);
            if (d < Dd + 0.01 || (best && d >= best.d)) continue;
            for (const off of CONTACT_OFFSETS){
                const a = Math.asin(Math.min(1, off * Dd / d));
                const c = Math.cos(a), s = Math.sin(a);
                const dir = { x: (dx * c - dz * s) / d, z: (dx * s + dz * c) / d };
                const reach = d * c - Math.sqrt(Math.max(0, Dd * Dd - d * d * s * s));
                // Another ball on in the way is a fair first contact too.
                if (assist.cueBlocked(Q, dir, reach, [cue, ...targets])) continue;
                if (!this.awayOk(dir, power || CONTACT_POWER)) continue;
                best = { b, d, dir };
                break;
            }
        }
        if (!best) return null;
        const pace = power || CONTACT_POWER + CONTACT_PER_M * best.d;
        return { kind: 'contact', ball: best.b, dir: best.dir, impulse: pace * MAX_IMPULSE, errMult: 1, spinX: 0, spinY: 0 };
    }

    /** A soft hit at the nearest ball on (any ball if none is listed),
        kept away from a touching ball. */
    softShot(targets){
        const cue = this.game.cueball.mesh.position;
        const balls = targets.length ? targets
            : this.game.balls.filter(b => b.id > 0 && b.onTable && !b.fallen);
        let ball = null, best = Infinity;
        for (const b of balls){
            if (b.fallen) continue;
            const d = Math.hypot(b.mesh.position.x - cue.x, b.mesh.position.z - cue.z);
            if (d < best){ best = d; ball = b; }
        }
        if (!ball) return { kind: 'soft', dir: { x: 1, z: 0 }, impulse: SOFT_POWER * MAX_IMPULSE, errMult: 1 };
        const dir = { x: (ball.mesh.position.x - cue.x) / (best || 1), z: (ball.mesh.position.z - cue.z) / (best || 1) };
        if (!this.awayOk(dir, SOFT_POWER)) return this.awayPlan(ball);
        return { kind: 'soft', ball, dir, impulse: SOFT_POWER * MAX_IMPULSE, errMult: 1, spinX: 0, spinY: 0 };
    }

    /* ---------- Break-off ---------- */

    /** Where the level places the cue ball for the break-off: on the
        baulk line between the brown and the yellow. */
    breakSpot(){
        return { x: BAULK_X, z: this.snk.breakOff.z };
    }

    /** The break-off: the end red of the back row on the cue ball's side,
        the line passing `thin` ball widths outside its centre, with the
        level's side and pace, so the cue ball runs off the top and side
        cushions back toward baulk and the reds stay packed. */
    breakOffPlan(targets){
        const reds = targets.filter(b => isRed(b.id) && !b.fallen);
        if (!reds.length) return null;
        const cue = this.game.cueball.mesh.position;
        const R = Ball.RADIUS;
        const backX = Math.max(...reds.map(b => b.mesh.position.x));
        const side = cue.z >= 0 ? 1 : -1;
        const end = reds.filter(b => b.mesh.position.x > backX - R)
            .reduce((a, b) => b.mesh.position.z * side > a.mesh.position.z * side ? b : a);
        const C = end.mesh.position;
        const { thin, power, side: english } = this.snk.breakOff;
        const dx = C.x - cue.x, dz = C.z + side * 2 * R * thin - cue.z;
        const d = Math.hypot(dx, dz);
        return { kind: 'breakoff', ball: end, dir: { x: dx / d, z: dz / d }, impulse: power * MAX_IMPULSE,
                 errMult: 1, spinX: side * (english || 0), spinY: 0 };
    }

    /* ---------- Ball in hand ---------- */

    /** In hand in the D: of `bihSamples` spots across it, the one with the
        best pot by the level's reckoning; with no pot from any, the start
        spot (InHandSearch, all at once). */
    inHandSpot(ctx){
        return this.inHandSearch(ctx).run();
    }

    /** The in-hand search, to be worked through a piece at a time
        (InHandSearch.step). */
    inHandSearch(ctx){
        return new InHandSearch(this, ctx);
    }

    /** One spot of the in-hand search: a random point of the D, scored by
        its best pot (null when a ball is in the way or there is no pot). */
    inHandSample(targets){
        const game = this.game, cue = game.cueball;
        const R = Ball.RADIUS;
        const r = D_RADIUS * Math.sqrt(Math.random()), a = Math.PI / 2 + Math.PI * Math.random();
        const x = BAULK_X + r * Math.cos(a), z = r * Math.sin(a);
        const clear = game.balls.every(b => b === cue || b.fallen || !b.onTable ||
            Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) >= 2 * R + 0.002);
        if (!clear) return null;
        cue.mesh.position.set(x, R, z);
        const e = this.snk.pick === 'random' ? this.scoreOnly(targets) : this.easiest(targets, 0, false);
        return e ? { spot: { x, z }, score: e.score } : null;
    }

    /** The best pot's aim-assist score (a beginner's eye). */
    scoreOnly(targets){
        const s = this.advisor.assist.findBest(targets);
        return s ? { score: s.score } : null;
    }

    /* ---------- Away from the shot ---------- */

    /** At the start of the AI's turn: 'claim' (only the black left and more
        than 7 ahead, def. 1(b), unless the level plays on for a maximum),
        'concede' (it needs as many snookers as its level gives up at, and
        conceding is allowed: someone needs snookers, Section 4 rule 2(b)),
        or null. */
    turnStart(rules, table, who = 'ai'){
        if (rules.mayClaim(who)){
            const maximum = this.snk.maxBreak && rules.breakPts === 140;
            return maximum ? null : 'claim';
        }
        const need = rules.snookersRequired(who, table);
        if (!need || !rules.mayConcede(table)) return null;
        const reds = table.filter(b => b.onTable && isRed(b.id)).length;
        const [many, few, colours] = this.snk.concede;
        const at = reds > 3 ? many : reds > 0 ? few : colours;
        return at && need >= at ? 'concede' : null;
    }

    /** After the opponent's foul (verdict `v`, this AI choosing): 'play',
        'playAgain' or 'replace' by the level's rule, always one of
        v.options. `match` is the SnookerMatch (for the table and the balls
        on). */
    foulChoice(v, match, who = 'ai'){
        const choice = this.levelFoulChoice(v, match, who);
        return v.options.includes(choice) ? choice : 'play';
    }

    /** foulChoice's choice before the options check. */
    levelFoulChoice(v, match, who){
        const snk = this.snk, opts = v.options;
        const replace = opts.includes('replace');
        const rules = match.rules;
        const seq = rules.missSeq;
        const count = seq ? seq.count : 0;
        if (snk.foulChoice === 'simple') return 'play';
        // The miss came from a snooker the offender may well fail again
        // (or, warned, a miss from there loses them the frame).
        const fromSnooker = replace && this.replaySnookered(rules);
        if (snk.foulChoice === 'basic'){
            return replace && fromSnooker && count <= snk.maxReplace ? 'replace' : 'play';
        }
        // Judged: what the table offers each way. Put back after a miss
        // from a snooker (or once warned, when one more miss loses them the
        // frame) unless the table now offers a good pot.
        const mine = this.chanceFor(match, who, true);
        if (replace && (fromSnooker || (seq && seq.warned)) && count <= snk.maxReplace && mine < 0.7) return 'replace';
        if (v.freeBall || mine >= 0.35 || !opts.includes('playAgain')) return 'play';
        const theirs = this.chanceFor(match, other(who), false);
        return theirs < 0.2 && mine < 0.2 && this.awkward() ? 'playAgain' : 'play';
    }

    /** The offender's replay from the original position (the balls put
        back) starts snookered on the balls on then. */
    replaySnookered(rules){
        const p = rules.pending;
        if (!p || !p.snapshot || !p.snapshot.positions) return false;
        const s = p.snapshot;
        const up = new Set(s.onTable);
        let ids;
        if (s.phase === 'red') ids = [...up].filter(isRed);
        else if (s.phase === 'colour') ids = [...up].filter(isColour);
        else ids = [COLOURS[s.cleared]].filter(id => up.has(id));
        if (!ids.length) return false;
        return isSnookered(s.positions, ids, { inHand: s.inHand });
    }

    /** `who`'s best pot chance from the table as it stands (by this level's
        reckoning), on the balls they would be on. */
    chanceFor(match, who, afterFoul){
        const mm = match.match;
        const balls = mm.targetsFor(who);
        const touch = this.touch;
        let p = 0;
        if (this.game.cueball.onTable && !this.game.cueball.fallen){
            this.touch = afterFoul ? this.touchingDirs() : [];
            const best = this.easiest(balls, 0, false);
            p = best ? best.p : 0;
        } else {
            // In hand: the best of a few spots in the D.
            this.touch = [];
            const cue = this.game.cueball.mesh.position, saved = cue.clone();
            // Only the cue ball moves, so each bank is worked out once.
            this.advisor.assist.fixedBalls(() => {
                for (const z of IN_HAND_LOOK){
                    cue.set(BAULK_X - 0.05, Ball.RADIUS, z);
                    const best = this.easiest(balls, 0, false);
                    if (best && best.p > p) p = best.p;
                }
            });
            cue.copy(saved);
        }
        this.touch = touch;
        return p;
    }

    /** The cue ball sits awkwardly: tight on a cushion. */
    awkward(){
        const p = this.game.cueball.mesh.position;
        return Math.abs(p.x) > RAIL_X - 0.03 || Math.abs(p.z) > RAIL_Z - 0.03;
    }
}

/**
 * A turn worked out over several frames while the AI sights its shot. The
 * turn is a generator (SnookerStrategy.turnFlow, escapeFlow): each step()
 * runs it until it has used STEP_BUDGET_MS or asks for a new frame (after
 * a piece of work that takes a frame on its own, such as one shadow
 * simulation), and its return value is the plan. AIPlayer steps it and
 * plays result().
 */
class SnookerThink {
    constructor(strategy, flow){
        this.strategy = strategy;
        this.view = { ctx: strategy.ctx, who: strategy.who, touch: strategy.touch, snookered: strategy.snookered };
        this.flow = flow;
        this.turn = true;
        this.done = false;
        this.final = null;
    }

    step(){
        if (this.done) return false;
        // The strategy's view of the table (who, the touching balls) is the
        // one this turn started from.
        Object.assign(this.strategy, this.view);
        const t0 = performance.now();
        for (;;){
            const r = this.flow.next();
            if (r.done){
                this.final = r.value;
                this.done = true;
                return false;
            }
            if (r.value === 'frame' || performance.now() - t0 > STEP_BUDGET_MS) return true;
        }
    }

    result(){
        return this.final;
    }
}

/**
 * The cue ball in hand in the D (SnookerStrategy.inHandSpot), worked out a
 * piece at a time so the AI can spread it over the frames it takes to step
 * up to the table: each step() tries spots for about STEP_BUDGET_MS, with
 * the strategy's view of the table this search started from, and puts the
 * cue ball's mesh back where it was; true while there is more to do. The
 * answer is `spot`.
 */
class InHandSearch {
    constructor(strategy, ctx){
        this.strategy = strategy;
        this.view = { ctx, who: ctx.snooker.who || 'ai', touch: [] };
        this.targets = ctx.targets.filter(b => !b.fallen && b.onTable);
        this.tried = 0;
        // The bank lines worked out so far (AimAssist.fixedBalls), kept from
        // step to step. Safe while the search lasts: only the cue ball moves
        // in it, nothing else moves while the AI steps up to the table, and
        // a banked ball found moved is worked out afresh anyway.
        this.memo = new Map();
        this.best = null;
        this.spot = null;
        this.done = false;
    }

    /** Work for about `budget` ms; true while there is more to do. */
    step(budget = STEP_BUDGET_MS){
        if (this.done) return false;
        const s = this.strategy, game = s.game, cue = game.cueball;
        Object.assign(s, this.view);
        const t0 = performance.now();
        const saved = cue.mesh.position.clone();
        try {
            // Only the cue ball moves, so each bank is worked out once.
            s.advisor.assist.fixedBalls(() => {
                while (this.tried < s.profile.bihSamples && performance.now() - t0 < budget){
                    this.tried++;
                    const e = s.inHandSample(this.targets);
                    if (e && (!this.best || e.score > this.best.score)) this.best = e;
                }
            }, this.memo);
        } finally {
            cue.mesh.position.copy(saved);
        }
        if (this.tried < s.profile.bihSamples) return true;
        this.spot = this.best ? this.best.spot : game.dSpot();
        this.done = true;
        return false;
    }

    /** All that is left, now. Returns `spot`. */
    run(){
        while (this.step(Infinity));
        return this.spot;
    }
}

export { SnookerStrategy, SnookerThink };
