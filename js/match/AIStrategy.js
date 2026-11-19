import { MAX_IMPULSE, RAIL_Z } from '../physics/tuning.js';
import { Table } from '../physics/Table.js';
import { playableStroke } from '../physics/CueReach.js';
import { LEAVE_JUDGE, potChance, shotValue, WIN_VALUE } from '../assist/ShotOdds.js';
import { isSnookered } from '../assist/EscapeSearch.js';
import { RackPlan } from '../assist/RackPlan.js';
import { ContactSearch } from '../assist/ContactSearch.js';
import { SafetySearch } from '../assist/SafetySearch.js';
import { SnookerStrategy } from './SnookerStrategy.js';

/**
 * What the AI plays, by its level (AILevels): which pot and how to play it
 * for position, when to play safe or kick, where to put the cue ball with
 * ball in hand or for the break. The plans come from ShotAdvisor; AIPlayer
 * then plays them with the level's execution error. On the snooker table
 * SnookerStrategy plays the levels' snooker.
 */
class AIStrategy {
    constructor(ai){
        this.ai = ai;
        this.snooker = new SnookerStrategy(this);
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
        if (ctx.snooker) return this.snooker.plan(ctx);
        return this.levelPlan(ctx);
    }

    /** The level's own choice on the pool tables. */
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
            const safe = !this.profile.sprayChance || Math.random() >= this.profile.sprayChance;
            const spray = advisor.planSpray(targets) || advisor.planSpray(targets, false);
            // The safety is worked out over the next frames (noPotFlow); the
            // spray stands in until it answers.
            if (spray && safe) return { ...spray, think: new PoolThink(this.noPotFlow(targets, opponents, rules, spray)) };
            return spray;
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
        way to a safety that leaves the opponent less. A brain with `plan:
        'rack'` (pro) plans the whole rack instead (rackTurn). */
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
        if (brain.plan === 'rack'){
            const turn = this.rackTurn({ targets, opponents, nextFor, rules }, self);
            if (turn) return turn;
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

        if (!best) return this.planNoPot(targets, opponents, tableOpen, rules);
        const { s, pos } = best;
        const pot = {
            dir: { x: s.aimDir.x, z: s.aimDir.z },
            impulse: pos.power * MAX_IMPULSE,
            errMult: 1,
            spinX: pos.x,
            spinY: pos.y,
            shot: s,
        };
        // Below the bar the safety is worked out over the next frames
        // (safeOrPot), the pot standing in until it answers.
        if (best.p < brain.shootP) return { ...pot, think: new PoolThink(this.safeOrPot(targets, opponents, rules, pot, best.p)) };
        return pot;
    }

    /** A pot under the bar (a generator for PoolThink): the safety when it
        leaves the opponent less than `safeGood` and less than the pot's own
        chance `p`, else the pot. */
    *safeOrPot(targets, opponents, rules, pot, p){
        const safe = yield* this.brainSafety(targets, opponents, rules);
        return safe && safe.oppP < Math.min(this.brain.safeGood, p) ? safe.plan : pot;
    }

    /** No pot on (a generator for PoolThink): the safety, else the spray.
        In 8-ball the pro then tries strokes through the shadow simulation
        (lastResort): a blast with the 8 hanging in a pocket's jaws often
        takes the cue ball in after it. */
    *noPotFlow(targets, opponents, rules, spray){
        const safe = yield* this.brainSafety(targets, opponents, rules);
        if (safe) return safe.plan;
        if (this.brain.plan === 'rack' && rules && rules.id === '8ball') return yield* this.lastResort(targets, opponents, spray);
        return spray;
    }

    /** A brain that plans the whole rack (pro): RackPlan works out the run
        over the next frames, the likeliest pot standing in meanwhile (its
        ball and pace, centre ball; banks only when nothing else is on).
        Null with no pot on the table. */
    rackTurn(ctx, self){
        const game = this.game, mode = game.mode;
        let top = null;
        for (const s of game.gameState.aimAssist.candidates(ctx.targets)){
            const p = potChance(s, self, { pace: s.power, mode, searched: true }).p;
            if (!top || p > top.p) top = { s, p };
        }
        if (!top) return null;
        const s = top.s;
        const stand = { dir: { x: s.aimDir.x, z: s.aimDir.z }, impulse: s.power * MAX_IMPULSE, errMult: 1,
                        spinX: 0, spinY: 0, shot: s };
        return { ...stand, think: new PoolThink(this.rackFlow(ctx, self, stand)) };
    }

    /** The planned turn (a generator for PoolThink): the plan's pot, or a
        safety when its pot chance (the level's own) is under `shootP` and a
        safety leaves the opponent less. With no plan in 8-ball (every pot
        it played out loses the game, RackPlan.refused, or every stroke it
        planned takes the cue ball in too), a safety, else the last resort:
        the stand-in pot could lose the game. */
    *rackFlow(ctx, self, stand){
        const brain = this.brain, game = this.game;
        const plan = new RackPlan(this.advisor, ctx, { judge: LEAVE_JUDGE, shots: brain.shots, userElev: 0 });
        while (plan.step()) yield 'frame';
        const best = plan.best;
        if (!best && plan.eightBall){
            const safe = yield* this.brainSafety(ctx.targets, ctx.opponents, ctx.rules);
            if (safe) return safe.plan;
            return yield* this.lastResort(ctx.targets, ctx.opponents, stand);
        }
        if (!best) return stand;
        const p = potChance(best.shot, self, { pace: best.power, x: best.x, y: best.y, elev: best.elev,
                                              mode: game.mode, searched: best.searched }).p;
        if (p < brain.shootP){
            const safe = yield* this.brainSafety(ctx.targets, ctx.opponents, ctx.rules);
            if (safe && safe.oppP < Math.min(brain.safeGood, p)) return safe.plan;
        }
        return { dir: { x: best.aimDir.x, z: best.aimDir.z }, impulse: best.power * MAX_IMPULSE, errMult: 1,
                 spinX: best.x, spinY: best.y, shot: best.shot };
    }

    /** The pro's last resort with no pot and no safety (a generator for
        PoolThink): the best plain stroke ContactSearch finds through the
        shadow simulation, the one that neither loses the game nor fouls if
        there is one; `stand` when no legal ball is in reach. */
    *lastResort(targets, opponents, stand){
        const s = new ContactSearch(this.game, targets, opponents);
        yield 'frame';
        while (s.step()) yield 'frame';
        const b = s.best;
        if (!b) return stand;
        return { kind: 'contact', ball: b.ball, dir: b.dir, impulse: b.power * MAX_IMPULSE, errMult: 1,
                 spinX: b.x, spinY: b.y };
    }

    /** A brain's safety, worked out over frames (a generator for
        PoolThink): SafetySearch's full and thin strokes with stun, draw and
        follow, the level's `safeties` best played out in the shadow
        physics, ranked by the pot chance each leaves the opponent (judged
        as a solid player), the lines kept to those the level's own aim can
        be sure to hit; one of the level's `safetyPool` best. Returns
        { plan, oppP } or null. */
    *brainSafety(targets, opponents, rules = null){
        const profile = this.profile;
        const s = new SafetySearch(this.game, targets, opponents, rules, {
            judge: LEAVE_JUDGE, self: profile, errMult: profile.safetyErrMult, userElev: 0, sims: this.brain.safeties });
        yield 'frame';
        while (s.step()) yield 'frame';
        const ranked = s.plans();
        if (!ranked.length) return null;
        const pool = ranked.slice(0, Math.min(profile.safetyPool, ranked.length));
        const pick = pool.length === 1 ? pool[0] : pool[(Math.random() * pool.length) | 0];
        return { plan: { ...pick.plan, errMult: profile.safetyErrMult }, oppP: pick.oppP };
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
        const search = this.inHandSearch(ctx);
        search.run();
        return search.spot;
    }

    /** The ball-in-hand search for this level, to be worked through a
        piece at a time: each step() is true while there is more to do,
        run() does the rest at once, and `spot` is the answer
        (ShotAdvisor's BallInHandSearch, SnookerStrategy's InHandSearch in
        the D). */
    inHandSearch(ctx){
        if (ctx.snooker) return this.snooker.inHandSearch(ctx);
        return this.advisor.ballInHandSearch(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position,
            this.profile.brain ? { self: this.profile, judge: LEAVE_JUDGE } : null);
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
        // Snooker breaks off from the D, where the level places it.
        if (rules && rules.id === 'snooker') return this.snooker.breakSpot();
        const side = Math.random() < 0.5 ? -1 : 1;
        const off = rules && rules.id === '9ball' ? RAIL_Z - 0.1 : 0.13 + 0.04 * Math.random();
        return { x: -Table.LENGTH / 4, z: side * off };
    }
}

// Work a planned turn does in one frame (ms) between its own pieces.
const STEP_MS = 10;

/**
 * A pool turn worked out over several frames while the AI sights its shot
 * (the pro's whole-rack plan). The turn is a generator (AIStrategy
 * .rackFlow): each step() runs it until it asks for a new frame or has used
 * STEP_MS, and its return value is the plan. AIPlayer steps it and plays
 * result().
 */
class PoolThink {
    constructor(flow){
        this.flow = flow;
        this.turn = true;
        this.done = false;
        this.final = null;
    }

    step(){
        if (this.done) return false;
        const t0 = performance.now();
        for (;;){
            const r = this.flow.next();
            if (r.done){
                this.final = r.value;
                this.done = true;
                return false;
            }
            if (r.value === 'frame' || performance.now() - t0 > STEP_MS) return true;
        }
    }

    result(){
        return this.final;
    }
}

export { AIStrategy };
