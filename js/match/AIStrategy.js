import { MAX_IMPULSE, RAIL_Z } from '../physics/tuning.js';
import { Table } from '../physics/Table.js';
import { Ball } from '../physics/Ball.js';
import { BAULK_X, D_RADIUS, isRed } from './SnookerSpec.js';
import { isSnookered as snookeredOn } from './SnookerRules.js';
import { playableStroke } from '../physics/CueReach.js';
import { LEAVE_JUDGE, potChance, shotValue, safetyLeft, WIN_VALUE } from '../assist/ShotOdds.js';
import { isSnookered } from '../assist/EscapeSearch.js';

// The snooker break-off (the frame's opening stroke, from the D) the
// stand-in plays, centre ball: the end red of the back row on the cue
// ball's side, struck thinly on its outside so the cue ball runs off the
// top and side cushions back toward baulk and the reds stay packed.
// `thin`: how far past the red's centre the cue ball's line passes, in ball
// widths (1 would just miss it); `power` of a full shot. Thinner and firmer
// brings the cue ball back further but needs a steadier aim, so it goes by
// the level's aim error (`maxAimErr`, degrees). Picked by trial in this
// game's physics (a scratch lab, 24 tries a level from a fresh rack), not
// from a source: pro never misses the red and comes back into baulk about
// 2 times in 3; hard misses about 1 in 12; easy and medium play fuller and
// softer, find a red about 9 times in 10 and leave the cue ball up the
// table.
const BREAK_OFF = [
    { maxAimErr: 0.05, thin: 0.85, power: 0.58 },
    { maxAimErr: 0.2, thin: 0.8, power: 0.58 },
    { maxAimErr: Infinity, thin: 0.6, power: 0.42 },
];
// Power of the stand-in's soft shots (a fraction of a full shot): a roll
// away from a touching ball, the last-resort hit at a ball on, and a sure
// contact after a miss (CONTACT_POWER plus CONTACT_PER_M a metre to the
// ball: enough to reach it and roll on past, at the weakest level's power
// error).
const AWAY_POWER = 0.15;
const SOFT_POWER = 0.3;
const CONTACT_POWER = 0.12, CONTACT_PER_M = 0.06;
// The lines that sure contact tries, as how far its line passes from the
// ball's centre in ball widths (0 full ball, 1 would just miss), fullest
// first, either side.
const CONTACT_OFFSETS = [0, 0.2, -0.2, 0.4, -0.4, 0.6, -0.6];

/**
 * What the AI plays, by its level (AILevels): which pot and how to play it
 * for position, when to play safe or kick, where to put the cue ball with
 * ball in hand or for the break. The plans come from ShotAdvisor; AIPlayer
 * then plays them with the level's execution error. On the snooker table a
 * stand-in (snookerPlan) plays the levels' pool choices on the balls on.
 */
class AIStrategy {
    constructor(ai){
        this.ai = ai;
    }

    get game(){ return this.ai.game; }
    get advisor(){ return this.ai.advisor; }
    get profile(){ return this.ai.profile; }

    /** The level's brain, with its own heyball settings on the heyball table. */
    get brain(){
        const b = this.profile.brain;
        return b && b.heyball && this.game.mode === 'snooker' ? { ...b, ...b.heyball } : b;
    }

    /** The shot this level would play from here, before execution error. */
    choosePlan(ctx){
        if (ctx.snooker) return this.snookerPlan(ctx);
        return this.levelPlan(ctx);
    }

    /** The level's own choice (pool, and the balls on in snooker). */
    levelPlan(ctx){
        if (this.profile.brain) return this.brainPlan(ctx);
        const { targets, opponents = [], tableOpen = false, nextFor = null, rules = null } = ctx;
        const shots = this.advisor.potCandidates(targets);

        let plan = null;
        if (shots.length){
            const shot = this.profile.pickRandom
                ? shots[(Math.random() * shots.length) | 0]
                : shots[0];
            // A disciplined level defends rather than take a desperate pot.
            if (shot.score >= this.profile.minPotScore){
                // 'sim' starts from the analytic answer; AIPlayer.planShot hands it to the search.
                const style = this.profile.position === 'sim' ? 'analytic' : this.profile.position;
                const pos = this.advisor.choosePosition(shot, targets, style,
                                                        nextFor ? nextFor(shot.ball) : null);
                plan = {
                    dir: { x: shot.aimDir.x, z: shot.aimDir.z },
                    impulse: pos.power * MAX_IMPULSE,
                    errMult: 1,
                    spinX: pos.x,
                    spinY: pos.y,
                    shot,
                };
            }
        }
        if (!plan) plan = this.planNoPot(targets, opponents, tableOpen, rules);
        return plan;
    }

    /** Nothing pottable: break an open rack, else play safe or spray by level.
        Snookered on every legal ball, it escapes: an 'escape' plan whose
        `targets` AIPlayer hands to the escape search, with the foul (a hit
        through whatever is in the way) as the plan until it answers. A level
        that doesn't see the way out (escape.chance) just plays the foul. */
    planNoPot(targets, opponents, tableOpen, rules = null){
        if (rules && rules.id === 'snooker') return this.snookerNoPot(targets, opponents, rules);
        const advisor = this.advisor;

        if (tableOpen){
            // One legal ball only (9-ball's lowest): the break must go through it.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        if (targets.length && targets.every(b => isSnookered(this.game, b))){
            const foul = advisor.planSpray(targets, false);
            const { chance } = this.profile.escape;
            if (!foul || (chance < 1 && Math.random() >= chance)) return foul;
            return { ...foul, kind: 'escape', targets };
        }

        if (this.profile.brain){
            if (!this.profile.sprayChance || Math.random() >= this.profile.sprayChance){
                const safe = this.brainSafety(targets, opponents, rules);
                if (safe) return safe.plan;
            }
            return advisor.planSpray(targets) || advisor.planSpray(targets, false);
        }

        if (Math.random() >= this.profile.sprayChance){
            const s = this.pickSafety(targets, opponents, rules);
            if (s) return s;
        }
        return advisor.planSpray(targets) || advisor.planSpray(targets, false);
    }

    /** Shot choice by pot chance (pro fully, hard as a weaker version).
        Every pot on the table, banks too, by the chance it thinks it has
        (ShotOdds at its own error, scaled by `belief`); the likeliest few
        played out for position with leaves judged by the chances they
        offer; each worth its chance times the ball plus its leave (the game
        ball outweighs any leave). A pot it can't back (below `shootP`) gives
        way to a safety that leaves the opponent less. */
    brainPlan({ targets, opponents = [], tableOpen = false, nextFor = null, rules = null }){
        const game = this.game, advisor = this.advisor, mode = game.mode;
        const brain = this.brain;
        const b = brain.belief;
        const self = { aimErrDeg: this.profile.aimErrDeg * b, powerErr: this.profile.powerErr * b,
                       tipErr: this.profile.tipErr * b };
        const searched = this.profile.position === 'sim';
        if (tableOpen){
            // A packed rack is broken, whatever bank a ball in it might offer.
            const b = advisor.planBreak(targets.length === 1 ? targets[0] : null);
            if (b) return b;
        }

        const shots = game.gameState.aimAssist.candidates(targets, true)
            .map(s => ({ s, p: potChance(s, self, { pace: s.power, mode, searched }).p }))
            .sort((a, b) => b.p - a.p)
            .slice(0, brain.shots);
        let best = null;
        for (const { s } of shots){
            const nextBalls = nextFor ? nextFor(s.ball) : advisor.nextAfter(s, targets, null);
            const pos = advisor.choosePosition(s, targets, 'analytic', nextBalls, LEAVE_JUDGE);
            const { elev } = playableStroke(game, s.cuePath[0], s.aimDir, 0, pos.y);
            const p = potChance(s, self, { pace: pos.power, y: pos.y, elev, mode, searched }).p;
            const value = nextBalls.some(b => b !== s.ball && !b.fallen) ? shotValue(p, pos.leave) : p * WIN_VALUE;
            if (!best || value > best.value) best = { s, pos, p, value };
        }

        if (best && best.p < brain.shootP){
            const safe = this.brainSafety(targets, opponents, rules);
            if (safe && safe.oppP < Math.min(brain.safeGood, best.p)) return safe.plan;
        }
        if (!best) return this.planNoPot(targets, opponents, tableOpen, rules);
        const { s, pos } = best;
        return {
            dir: { x: s.aimDir.x, z: s.aimDir.z },
            impulse: pos.power * MAX_IMPULSE,
            errMult: 1,
            spinX: pos.x,
            spinY: pos.y,
            shot: s,
        };
    }

    /** A brain's safety: of the advisor's best few, ranked by the pot
        chance each leaves the opponent (judged as a solid player), one of the
        level's `safetyPool` best. Returns { plan, oppP } or null. */
    brainSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        const ranked = [];
        for (const c of candidates.slice(0, this.brain.safeties)){
            const oppP = safetyLeft(this.game, c, opponents, LEAVE_JUDGE).p;
            ranked.push({ plan: { ...c, errMult: this.profile.safetyErrMult }, oppP });
        }
        if (!ranked.length) return null;
        ranked.sort((a, b) => a.oppP - b.oppP);
        const pool = ranked.slice(0, Math.min(this.profile.safetyPool, ranked.length));
        return pool.length === 1 ? pool[0] : pool[(Math.random() * pool.length) | 0];
    }

    /** One of the advisor's ranked safeties. Lower levels pick from a wider
        pool and add aim error. */
    pickSafety(targets, opponents, rules = null){
        let candidates = this.advisor.safetyCandidates(targets, opponents);
        // 9-ball: a safety that leaves both balls short of a cushion is a foul.
        if (rules && rules.requiresRailAfterContact) candidates = candidates.filter(c => c.railOk);
        if (!candidates.length) return null;
        const pool = candidates.slice(0, Math.min(this.profile.safetyPool, candidates.length));
        const pick = pool[(Math.random() * pool.length) | 0];
        return { ...pick, errMult: this.profile.safetyErrMult };
    }

    /** Ball in hand: the best of `bihSamples` sampled cue-ball spots, or
        null. */
    ballInHandSpot(ctx){
        if (ctx.snooker) return this.snookerInHandSpot(ctx.targets);
        const best = this.advisor.bestBallInHandSpot(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position,
            this.profile.brain ? { self: this.profile, judge: LEAVE_JUDGE } : null);
        return best ? best.spot : null;
    }

    /** Where players break from, on the head string. 9-ball: beside a long
        rail, square on the 1, so the push runs through the pack and drives
        the far wing ball at its corner. 8-ball: 13-17 cm off centre (about
        half a diamond), square on the head ball (Dr. Dave's power break):
        the second-row balls leave at different speeds toward the side
        pockets. Measured at 150% on a tight rack, with pro's aim, a ball goes
        down on 83-87% of breaks from there; from 3-8 cm only 40%, as the
        square hit is so near dead centre that the push all runs to the two
        back corner balls. */
    breakSpot(rules){
        // Snooker breaks off from the D: the start spot between the brown
        // and the yellow.
        if (rules && rules.id === 'snooker') return this.game.dSpot();
        const side = Math.random() < 0.5 ? -1 : 1;
        const off = rules && rules.id === '9ball' ? RAIL_Z - 0.1 : 0.13 + 0.04 * Math.random();
        return { x: -Table.LENGTH / 4, z: side * off };
    }

    /* ---------- Snooker stand-in ---------- */

    /** A stand-in snooker player until the real snooker AI: the break-off
        (never a smash into the pack); a soft roll straight away from a ball
        on that the cue ball rests against (rule 8: it must not move); else
        the level's own pool choice on the balls on; and with nothing found,
        a soft hit at the nearest ball on, so it never stands at the table.
        `ctx.snooker`: { breakOff, awayFrom (the touching ball, when every
        ball on touches the cue ball) }. */
    snookerPlan(ctx){
        const { breakOff, awayFrom, missed } = ctx.snooker;
        if (breakOff && !missed){
            const plan = this.snookerBreakOff(ctx.targets);
            if (plan) return plan;
        }
        if (awayFrom) return this.playAway(awayFrom);
        // Playing again after a foul and a miss: make sure of the contact
        // first (three misses with a ball on in full view lose the frame).
        if (missed){
            const plan = this.safeContact(ctx.targets);
            if (plan) return plan;
        }
        return this.levelPlan(ctx) || this.softShot(ctx.targets);
    }

    /** Nothing to pot on the snooker table: snookered on every ball on (the
        rules' test: balls on never block each other), the escape; else the
        level's safety, or its spray, as on pool; failing those, a soft hit
        at the nearest ball on. */
    snookerNoPot(targets, opponents, rules){
        if (targets.length && snookeredOn(this.game.positions(), targets.map(b => b.id))){
            const foul = this.softShot(targets);
            const { chance } = this.profile.escape;
            if (chance < 1 && Math.random() >= chance) return foul;
            return { ...foul, kind: 'escape', targets };
        }
        if (!this.profile.sprayChance || Math.random() >= this.profile.sprayChance){
            const safe = this.profile.brain ? this.brainSafety(targets, opponents, rules)
                                            : this.pickSafety(targets, opponents, rules);
            if (safe) return safe.plan || safe;
        }
        return this.advisor.planSpray(targets) || this.softShot(targets);
    }

    /** A soft hit on the nearest ball on that a straight line reaches clear
        of every ball not on: full ball if that line is clear, else the
        fullest clear contact. Null when none shows. */
    safeContact(targets){
        const cue = this.game.cueball, assist = this.advisor.assist;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const D = 2 * Ball.RADIUS;
        let best = null;
        for (const b of targets){
            if (b.fallen) continue;
            const dx = b.mesh.position.x - Q.x, dz = b.mesh.position.z - Q.z, d = Math.hypot(dx, dz);
            if (d < D + 0.01 || (best && d >= best.d)) continue;
            // The cue ball's line passing `off` of a ball width from the
            // ball's centre, fullest first; it meets the ball `reach` on.
            for (const off of CONTACT_OFFSETS){
                const a = Math.asin(Math.min(1, off * D / d));
                const c = Math.cos(a), s = Math.sin(a);
                const dir = { x: (dx * c - dz * s) / d, z: (dx * s + dz * c) / d };
                const reach = d * c - Math.sqrt(Math.max(0, D * D - d * d * s * s));
                // Another ball on in the way is a fair first contact too.
                if (assist.sweepBlocked(Q, dir, reach, [cue, ...targets])) continue;
                best = { b, d, dir };
                break;
            }
        }
        if (!best) return null;
        return { kind: 'contact', ball: best.b, dir: best.dir,
                 impulse: (CONTACT_POWER + CONTACT_PER_M * best.d) * MAX_IMPULSE, errMult: 1 };
    }

    /** The break-off (BREAK_OFF): the end red of the back row on the cue
        ball's side of the table, thin on its outside. */
    snookerBreakOff(targets){
        const reds = targets.filter(b => isRed(b.id) && !b.fallen);
        if (!reds.length) return null;
        const cue = this.game.cueball.mesh.position;
        const R = Ball.RADIUS;
        const backX = Math.max(...reds.map(b => b.mesh.position.x));
        const side = cue.z >= 0 ? 1 : -1;
        const end = reds.filter(b => b.mesh.position.x > backX - R)
            .reduce((a, b) => b.mesh.position.z * side > a.mesh.position.z * side ? b : a);
        const C = end.mesh.position;
        const { thin, power } = BREAK_OFF.find(b => this.profile.aimErrDeg <= b.maxAimErr);
        const dx = C.x - cue.x, dz = C.z + side * 2 * R * thin - cue.z;
        const d = Math.hypot(dx, dz);
        return {
            kind: 'breakoff', ball: end, dir: { x: dx / d, z: dz / d },
            impulse: power * MAX_IMPULSE, errMult: 1, spinX: 0, spinY: 0,
        };
    }

    /** Straight away from `ball`, softly. */
    playAway(ball){
        const cue = this.game.cueball.mesh.position, p = ball.mesh.position;
        const dx = cue.x - p.x, dz = cue.z - p.z, d = Math.hypot(dx, dz) || 1;
        return { kind: 'away', ball, dir: { x: dx / d, z: dz / d }, impulse: AWAY_POWER * MAX_IMPULSE, errMult: 1 };
    }

    /** A soft hit at the nearest ball on (any ball if none is listed). */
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
        const dx = ball.mesh.position.x - cue.x, dz = ball.mesh.position.z - cue.z;
        return { kind: 'soft', ball, dir: { x: dx / (best || 1), z: dz / (best || 1) },
                 impulse: SOFT_POWER * MAX_IMPULSE, errMult: 1 };
    }

    /** In hand on the snooker table: the best pot from `bihSamples` spots
        across the D (each spot equally likely anywhere in it); with no pot
        from any, the start spot. */
    snookerInHandSpot(targets){
        const game = this.game, cue = game.cueball, assist = this.advisor.assist;
        const R = Ball.RADIUS;
        const saved = cue.mesh.position.clone();
        let best = null;
        for (let i = 0; i < this.profile.bihSamples; i++){
            const r = D_RADIUS * Math.sqrt(Math.random()), a = Math.PI / 2 + Math.PI * Math.random();
            const x = BAULK_X + r * Math.cos(a), z = r * Math.sin(a);
            const clear = game.balls.every(b => b === cue || b.fallen || !b.onTable ||
                Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z) >= 2 * R + 0.002);
            if (!clear) continue;
            cue.mesh.position.set(x, R, z);
            const s = assist.findBest(targets);
            if (s && (!best || s.score > best.score)) best = { spot: { x, z }, score: s.score };
        }
        cue.mesh.position.copy(saved);
        return best ? best.spot : game.dSpot();
    }
}

export { AIStrategy };
