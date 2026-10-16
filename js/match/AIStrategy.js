import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, RAIL_Z } from '../physics/tuning.js';
import { Table } from '../physics/Table.js';
import { playableStroke } from '../physics/CueReach.js';
import { LEAVE_JUDGE, potChance, leaveValue, shotValue } from '../assist/ShotOdds.js';
import { isSnookered } from '../assist/EscapeSearch.js';

// What potting the game ball is worth to a brain, against any leave.
const WIN_VALUE = 3;

/**
 * What the AI plays, by its level (AILevels): which pot and how to play it
 * for position, when to play safe or kick, where to put the cue ball with
 * ball in hand or for the break. The plans come from ShotAdvisor; AIPlayer
 * then plays them with the level's execution error.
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
        const cue = this.game.cueball;
        const ranked = [];
        for (const c of candidates.slice(0, this.brain.safeties)){
            const savedCue = cue.mesh.position.clone();
            const savedBall = c.ball.mesh.position.clone();
            cue.mesh.position.set(c.cueRest.x, Ball.RADIUS, c.cueRest.z);
            c.ball.mesh.position.set(c.objRest.x, Ball.RADIUS, c.objRest.z);
            const left = leaveValue(this.game, opponents, c.cueRest, LEAVE_JUDGE);
            cue.mesh.position.copy(savedCue);
            c.ball.mesh.position.copy(savedBall);
            ranked.push({ plan: { ...c, errMult: this.profile.safetyErrMult }, oppP: left.best ? left.best.p : 0 });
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
        const best = this.advisor.bestBallInHandSpot(
            ctx.targets, this.profile.bihSamples, ctx.nextFor, this.profile.position,
            this.profile.brain ? { self: this.profile, judge: LEAVE_JUDGE } : null);
        return best ? best.spot : null;
    }

    /** Where players break from, on the head string. 9-ball: beside a long
        rail, square on the 1, so the push runs through the pack and drives
        the far wing ball at its corner. 8-ball: a few cm off centre, square
        on the head ball (Dr. Dave's power break): the second-row balls leave
        at different speeds toward the side pockets. */
    breakSpot(rules){
        const side = Math.random() < 0.5 ? -1 : 1;
        const off = rules && rules.id === '9ball' ? RAIL_Z - 0.1 : 0.03 + 0.05 * Math.random();
        return { x: -Table.LENGTH / 4, z: side * off };
    }
}

export { AIStrategy };
