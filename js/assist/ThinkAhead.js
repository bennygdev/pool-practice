import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE } from '../physics/tuning.js';
import { playableStroke, strokeComfort } from '../physics/CueReach.js';
import { potChance, leaveValue, shotValue, WIN_VALUE } from './ShotOdds.js';
import { PositionSearch } from './PositionSearch.js';
import { isColour, isRed } from '../match/SnookerSpec.js';
import { potWorth, snookerLeave, snookerNext, comesBack, respotPoint, freeBallOn } from './SnookerCoach.js';

/**
 * Thinking ahead, the way a strong player runs a rack: "always think at
 * least three balls ahead" (Dr. Dave's pattern play). Every stroke on the
 * pot on the table is played out to where the cue ball stops, and so is
 * every stroke on the ball after it from there, and the leave each one
 * gives is judged by the shot it offers on the third ball. A stroke is worth
 *
 *   p₁ × (1 + p₂ × (1 + leave₃))
 *
 * with p an experienced player's pot chance (ShotOdds.potChance, `judge`)
 * and leave₃ what the third ball offers (ShotOdds.leaveValue, its best three
 * chances). Each 1 is a ball potted, so the worth reads as balls in a row.
 * Potting the game ball is worth WIN_VALUE.
 *
 * On the snooker table a pot is worth its points instead (in balls, see
 * SnookerCoach.POINTS_PER_BALL) and there is no game ball: red, then any
 * colour, then a red again, with each colour taken after a red put back on
 * its spot for the leave that follows (SnookerCoach.snookerNext), and the
 * last ball judged by points too (SnookerCoach.snookerLeave). So after a
 * red the colour is picked by its value and by the position it gives on
 * the next red.
 *
 * The plan is worked out on the closed-form rests (ShotAdvisor
 * .positionStrokes: cloth and cushions, other balls ignored). The shot on the
 * table is then played for real by the A key's full shadow search
 * (PositionSearch: tip heights, side english and paces, each simulated with
 * the game's physics and re-run a tenth soft and hard), with every leave it
 * finds judged the same way. A few milliseconds of work per step(), so the
 * game keeps rendering.
 */

// The balls planned after the one on the table; the last of them is only
// judged by the shot it is left.
const DEPTH = 2;
// The shot on the table: every tip height at three paces, as
// ShotAdvisor.choosePosition plays it.
const ROOT_TIPS = [-1, -0.5, 0, 0.5, 1];
const ROOT_MULTS = [1, 1.4, 1.9];
// Later shots: the likeliest few direct and rail pots, with fewer strokes.
const LATER_SHOTS = 3;
// On the snooker table the colours after a red are told apart by points,
// so each ball's likeliest pot counts and the best few by chance times
// points are planned: the black stays in the plan when it is on at all.
// Four is an estimate (more costs time, fewer drops good colours).
const LATER_BALLS_SNOOKER = 4;
const LATER_TIPS = [-1, 0, 1];
const LATER_MULTS = [1, 1.5];
// A cue ball left this close to a pocket risks the scratch (as in
// PositionSearch).
const POCKET_ZONE = 0.16;
// Keep it simple: each unit of draw or follow costs this much (a tenth of a
// ball for full draw) and each unit of side twice as much (squirt, swerve
// and throw make it the riskiest), so a fancier stroke must clearly earn its
// place. The pot chance only carries part of that risk (the squirt of a tip
// off its mark).
const PLAIN = 0.1;
const PLAIN_SIDE = 0.2;
// The shadow search as the A key runs it, with that preference.
const SEARCH = { ...PositionSearch.FULL, plain: PLAIN, plainSide: PLAIN_SIDE };
// Planning work per step, in ms.
const BUDGET_MS = 8;

class ThinkAhead {
    /** The run from here on `ctx.targets` (with `ctx.nextFor` saying what
        is on after each ball), judged for `judge` (an error profile): the
        `shots` likeliest pots are planned. A stroke on the table below
        `minP` (in a match, the bar a pot must clear to be worth more than a
        safety) is only taken when no stroke clears it. `userElev` is the
        stick's raise for the shadow search (null: no stick). `roots`: the
        balls to start from, if not every target (the A key's aimed ball).
        `search`: the shadow search's settings (the A key's full search by
        default; the AI passes a quicker set so it never holds up the game,
        or null to play the plan's own stroke). `leaf`: what the last
        planned leave is worth, if not the shot it offers on the third ball:
        leaf(cue, balls, prev) → { value, plan } (RackPlan values the rest
        of the rack there). */
    constructor(advisor, ctx, { judge, shots = 3, minP = 0, userElev = null, roots = null, search = SEARCH,
                                leaf = null }){
        this.advisor = advisor;
        this.searchSet = search;
        this.leaf = leaf;
        this.game = advisor.game;
        this.judge = judge;
        this.minP = minP;
        this.userElev = userElev;
        this.rules = ctx.rules || null;
        const targets = ctx.targets;
        this.nextFor = ctx.nextFor || (ball => advisor.nextAfter({ ball }, targets, null));
        this.snooker = this.game.onSnooker;
        // Snooker with a free ball: the real ball on, whose value the free
        // ball potted now takes (rule 12(a)(ii)).
        this.freeOn = this.snooker ? freeBallOn(ctx) : null;
        // Snooker: on a choice of colours after a red, so the colour potted
        // now comes back on its spot (a free ball in the colours is handled
        // by comesBack: the free ball comes back, the colour on stays down).
        this.colourAfterRed = this.snooker && !this.freeOn && targets.length > 1 && targets.every(b => isColour(b.id));
        this.done = false;
        this.search = null;
        // The best stroke so far on each planned pot, and the best of all
        // and of those that clear minP.
        this.byShot = new Map();
        this.pick = null;
        this.pickOverBar = null;
        this.best = null;

        const mode = this.game.mode;
        // The pots on the table by their chance at the natural pace.
        this.likeliest = advisor.assist.candidates(roots || targets, true)
            .map(shot => ({ shot, p: potChance(shot, judge, { pace: shot.power, mode }).p }))
            .sort((a, b) => b.p - a.p)
            .slice(0, shots);
        this.queue = [];
        for (const { shot, p } of this.likeliest){
            const after = this.after(shot.ball);
            const strokes = advisor.positionStrokes(shot, ROOT_TIPS, ROOT_MULTS);
            // No cue-ball run to plan (frozen to the ball): the natural stroke.
            if (!strokes.length){
                const worth = this.snooker ? p * potWorth(shot.ball.id, this.freeOn) : after.length ? p : p * WIN_VALUE;
                this.consider({ shot, after, p, y: 0, elev: 0, power: shot.power, pi: 0,
                                rest: null, worth, plan: [], rank: worth });
            }
            for (const stroke of strokes){
                if (!stroke.pocketed) this.queue.push({ shot, after, stroke });
            }
        }
    }

    /** Plan for up to BUDGET_MS, then the shadow search, one simulation per
        step. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
        if (this.search){
            if (this.search.step()) return true;
            return this.finish();
        }
        const t0 = performance.now();
        while (this.queue.length && performance.now() - t0 < BUDGET_MS) this.judgeRoot(this.queue.shift());
        if (this.queue.length) return true;
        return this.refine();
    }

    /** One stroke on a pot on the table: its chance from here and what its
        leave offers over the next balls. */
    judgeRoot({ shot, after, stroke: s }){
        const power = s.strength / MAX_IMPULSE;
        const p = potChance(shot, this.judge, { pace: power, y: s.y, elev: s.elev, mode: this.game.mode }).p;
        let worth = this.worth(p, shot.ball, null, true), plan = [];
        if (after.length){
            const ahead = this.from(s.rest, [shot.ball], () => this.value(s.rest, after, DEPTH - 1, shot.ball));
            worth = this.worth(p, shot.ball, ahead.value, true);
            plan = ahead.plan;
        }
        this.consider({ shot, after, p, y: s.y, elev: s.elev, power, pi: s.pi, rest: s.rest, worth, plan,
                        rank: worth - this.fuss(s) });
    }

    consider(c){
        const was = this.byShot.get(c.shot);
        if (!was || c.rank > was.rank) this.byShot.set(c.shot, c);
        if (!this.pick || c.rank > this.pick.rank) this.pick = c;
        if (c.p >= this.minP && (!this.pickOverBar || c.rank > this.pickOverBar.rank)) this.pickOverBar = c;
    }

    /** What being at `cue` on `balls` is worth, `depth` balls ahead: the best
        stroke on the likeliest pots, each worth its chance times (1 + what
        its leave is worth), or WIN_VALUE times for the game ball; at depth 0
        the shot the leave offers (leaveValue). The cue ball's mesh is at
        `cue` and planned balls are off the table. `prev` is the ball potted
        just before (on the snooker table it says what is on after each
        ball). Returns { value, plan }, the plan being the shots in order
        ({ shot, p, y, power, rest, last }, `last` for the game ball; the
        final one, judged only, is { shot, p }). */
    value(cue, balls, depth, prev = null){
        const game = this.game, mode = game.mode;
        const live = balls.filter(b => !b.fallen);
        if (depth <= 0){
            if (this.leaf) return this.leaf(cue, live, prev);
            const left = this.snooker ? snookerLeave(game, live, cue, this.judge)
                                      : leaveValue(game, live, cue, this.judge);
            return { value: left.value, plan: left.best ? [{ shot: left.best.shot, p: left.best.p }] : [] };
        }
        const chance = (shot, power, y, elev) =>
            potChance(shot, this.judge, { pace: power, y, elev, mode }).p * strokeComfort(game, cue, shot.aimDir);
        const scored = this.advisor.assist.candidates(live, false, undefined, false)
            .map(shot => {
                const st = playableStroke(game, cue, shot.aimDir, 0, 0, 0);
                return { shot, p: chance(shot, shot.power, st.y, st.elev) };
            })
            .sort((a, b) => b.p - a.p);
        const likeliest = this.snooker ? this.byPoints(scored) : scored.slice(0, LATER_SHOTS);
        let best = { value: 0, rank: -Infinity, plan: [] };
        for (const { shot, p: natural } of likeliest){
            const after = this.after(shot.ball, prev);
            const strokes = this.advisor.positionStrokes(shot, LATER_TIPS, LATER_MULTS);
            if (!strokes.length){
                const v = this.snooker ? natural * potWorth(shot.ball.id) : after.length ? natural : natural * WIN_VALUE;
                if (v > best.rank){
                    best = { value: v, rank: v,
                             plan: [{ shot, p: natural, y: 0, power: shot.power, rest: null, last: !after.length }] };
                }
                continue;
            }
            for (const s of strokes){
                if (s.pocketed) continue;
                const power = s.strength / MAX_IMPULSE;
                const p = chance(shot, power, s.y, s.elev);
                let v = this.worth(p, shot.ball, null), deeper = [];
                if (after.length){
                    const ahead = this.from(s.rest, [shot.ball],
                                            () => this.value(s.rest, after, depth - 1, shot.ball), prev);
                    v = this.worth(p, shot.ball, ahead.value);
                    deeper = ahead.plan;
                }
                const rank = v - this.fuss(s);
                if (rank > best.rank){
                    best = { value: v, rank,
                             plan: [{ shot, p, y: s.y, power, rest: s.rest, last: !after.length }, ...deeper] };
                }
            }
        }
        return best;
    }

    /** Ties go to the plainer stroke and the softer pace; a cue ball left by
        a pocket mouth costs half a ball. */
    fuss(s){
        let f = 0.02 * s.pi + PLAIN * Math.abs(s.y);
        for (const p of this.advisor.assist.pockets){
            if (Math.hypot(s.rest.x - p.x, s.rest.z - p.z) < POCKET_ZONE) f += 0.5;
        }
        return f;
    }

    /** Snooker, once planned: what each colour offers after the red on the
        table drops with the cue ball at `rest`, as the plan judges it, for
        the coach to say why it took its colour. [{ ball, value, plan }],
        best first; [] unless the plan starts with a red. */
    colourOptions(rest){
        const red = this.pick && this.pick.shot.ball;
        if (!this.snooker || !red || !isRed(red.id) || !rest) return [];
        return this.from(rest, [red], () => this.after(red).map(ball =>
            ({ ball, ...this.value(rest, [ball], DEPTH - 1, red) })))
            .sort((a, b) => b.value - a.value);
    }

    /** A pot's worth from its chance `p` and what follows (`ahead`, null
        when nothing does): balls in a row, the game ball WIN_VALUE; on the
        snooker table points (no game ball), a free ball potted now (`root`)
        worth the ball on's. */
    worth(p, ball, ahead, root = false){
        if (this.snooker) return p * (potWorth(ball.id, root ? this.freeOn : null) + (ahead === null ? 0 : ahead));
        return ahead === null ? p * WIN_VALUE : shotValue(p, ahead);
    }

    /** Snooker: of pots sorted by chance, each ball's likeliest, and of
        those the best few by chance times points. */
    byPoints(scored){
        const seen = new Set();
        const top = scored.filter(({ shot }) => !seen.has(shot.ball) && !!seen.add(shot.ball));
        return top.sort((a, b) => b.p * potWorth(b.shot.ball.id) - a.p * potWorth(a.shot.ball.id))
            .slice(0, LATER_BALLS_SNOOKER);
    }

    /** What is on once `ball` drops (planned balls already off the table).
        On the snooker table, `prev` is the ball potted before it in the
        plan, or null for the ball on the table now, whose next the rules
        give (a colour that comes back stays among them). */
    after(ball, prev = null){
        if (!this.snooker) return this.nextFor(ball).filter(b => b !== ball && !b.fallen);
        if (!prev) return this.nextFor(ball).filter(b => !b.fallen && (b !== ball || this.back(ball, null)));
        return snookerNext(this.game, ball, prev);
    }

    /** Snooker: does `ball`, potted after `prev` (null: the ball on the
        table now), go back on its spot? */
    back(ball, prev){
        return comesBack(this.game, ball, prev ? isRed(prev.id) : this.colourAfterRed);
    }

    /** Run `fn` with the cue ball at `spot` and `balls` off the table, then
        put them back. On the snooker table a colour that comes back (potted
        after `prev`, see back) goes on its spot instead. */
    from(spot, balls, fn, prev = null){
        const cue = this.game.cueball.mesh.position;
        const saved = cue.clone();
        const flags = balls.map(b => [b, b.fallen, b.onTable, this.snooker ? b.mesh.position.clone() : null]);
        cue.set(spot.x, Ball.RADIUS, spot.z);
        for (const b of balls){
            if (this.snooker && this.back(b, prev)){
                const at = respotPoint(this.game, b, spot);
                b.mesh.position.set(at.x, Ball.RADIUS, at.z);
                b.fallen = false;
                b.onTable = true;
            } else {
                b.fallen = true;
                b.onTable = false;
            }
        }
        try { return fn(); }
        finally {
            for (const [b, fallen, onTable, at] of flags){
                b.fallen = fallen;
                b.onTable = onTable;
                if (at) b.mesh.position.copy(at);
            }
            cue.copy(saved);
        }
    }

    /** The plan is settled: play its pot out for real with the shadow search,
        judging each leave by the balls after it. The game ball, or a pot with
        no cue-ball run, needs no search. */
    refine(){
        if (this.pickOverBar) this.pick = this.pickOverBar;
        const pick = this.pick;
        if (!pick || !pick.after.length || !pick.rest || !this.searchSet) return this.finish();
        // The stroke's own chance from here (the pot is still on the table),
        // then the leave from where the simulation left the cue ball. With
        // the plan over the bar, a stroke under it is no option.
        const shot = pick.shot, mode = this.game.mode;
        const barred = pick.p >= this.minP;
        const ahead = (rest, c) => {
            const p = potChance(shot, this.judge, { pace: c.power, x: c.x, y: c.y, elev: c.elev, mode }).p;
            const v = this.from(rest, [shot.ball], () => this.value(rest, pick.after, DEPTH - 1, shot.ball));
            const worth = barred && p < this.minP ? -1 : this.worth(p, shot.ball, v.value, true);
            return { reply: v.plan.length ? v.plan[0].shot : null, worth, plan: v.plan, p };
        };
        this.search = new PositionSearch(this.game, pick.shot, pick.after, this.rules,
                                         this.searchSet, this.userElev, this.judge, ahead);
        return true;
    }

    /** The answer: the search's stroke when it found one, else the plan's.
        { shot, x, y, elev, power, aimDir, rest, worth, plan, searched }. */
    finish(){
        this.done = true;
        const pick = this.pick;
        if (!pick) return false;
        const s = this.search && this.search.best;
        this.best = s
            ? { shot: pick.shot, x: s.x, y: s.y, elev: s.elev, power: s.power, pi: s.pi, aimDir: s.aimDir,
                rest: s.rest, worth: s.worth, plan: s.plan || [], searched: true }
            : { shot: pick.shot, x: 0, y: pick.y, elev: pick.elev, power: pick.power, pi: pick.pi,
                aimDir: pick.shot.aimDir, rest: pick.rest, worth: pick.worth, plan: pick.plan, searched: false };
        return false;
    }
}

export { ThinkAhead };
