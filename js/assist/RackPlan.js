import { Ball } from '../physics/Ball.js';
import { RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { ballChance, potChance, WIN_VALUE } from './ShotOdds.js';
import { ThinkAhead } from './ThinkAhead.js';
import { PositionSearch } from './PositionSearch.js';

/**
 * The whole rack planned, the way a strong player plans a run-out. Dr.
 * Dave's pattern play: think at least three balls ahead, plan back from the
 * game ball (with a "key ball" before it that gives easy position on it),
 * keep the cue ball's trips short and aim for the wide part of each
 * position zone (the area the cue ball can stop in and still leave an easy
 * pot on the next ball).
 *
 * 1. Links. For each ball still to pot and each pocket it can go in, a few
 *    cue-ball spots in its position zone (ZONE_DIST behind the ghost ball,
 *    straight on and a little cut). From each spot the pot is played with
 *    three tip heights at two paces (ShotAdvisor.positionStrokes: cloth and
 *    cushions, other balls ignored), and each other ball's pot chance is
 *    taken where the cue ball stops (ShotOdds.ballChance, an experienced
 *    player's error). The best stroke's chance, averaged over the zone's
 *    spots, best pocket, is the link from that ball to the other: how well
 *    potting one sets up the next, between 0 and 1.
 * 2. The rest of the rack. From any ball just potted, every order of the
 *    balls left is tried, each ball worth its link times (1 + what follows
 *    it), the game ball WIN_VALUE (as ThinkAhead counts it): the run
 *    expected, in balls. 8-ball: the shooter's group in any order, then the
 *    8 (an open table plans solids and stripes apart, the first pot picks
 *    one). 9-ball: the balls in number order.
 * 3. The shot on the table. ThinkAhead plans the next three balls on the
 *    real cue-ball rests and values the last leave by the rest of the rack
 *    from there (the best third ball's chance times 1 + its run), so a pot
 *    that uses up the key ball or strands a ball no other ball leads to
 *    counts for less. The quick shadow search then plays the chosen pot out
 *    for real; a stroke that scratches, or sinks the 8 before its turn, is
 *    no option, and a pot with no other stroke (say, into a pocket the 8
 *    hangs in) gives way to ThinkAhead's next best pot. Planned again
 *    before every shot.
 *
 * The A key plans the same way from the ball the player aims at (`roots`),
 * holding every stroke to the pot chance it must keep (`minP`).
 *
 * Each step() does a few milliseconds of work, so the game keeps drawing.
 * The links are worked out on the table as it is, so a ball another ball
 * hides stays hidden in the plan; clusters are not planned to be broken.
 */

// Position zone: cue-ball spots this far (m) behind the ghost ball, straight
// on and cut either way. About a foot and a half from the object ball, the
// distance coaches suggest for easy position; the angle keeps the pot easy
// while giving the cue ball somewhere to go. Both are estimates.
const ZONE_DIST = 0.45;
const ZONE_CUTS = [0, 25, -25].map(d => d * Math.PI / 180);
// The strokes tried from each spot, as ThinkAhead tries later shots.
const ZONE_TIPS = [-1, 0, 1];
const ZONE_MULTS = [1, 1.5];
// The shadow search on the chosen pot: the AI's quick set, with the coach's
// preference for plain strokes (as the snooker AI plays it).
const SEARCH = { ...PositionSearch.QUICK, plain: 0.1, plainSide: 0.2 };
// On the game ball there is no position to play, only a clean pot. The
// search's best few are also re-run 0.1 degrees off line either way (about
// three times the pro's aim error, as ContactSearch checks its strokes): on
// a ball hanging in the jaws the cue ball can follow it in off a hit only a
// hair thin or thick. Three finalists and a few more simulations make room
// for those runs. Each unit of draw, follow or side costs PositionSearch's
// own small default, so those checks decide: a stroke that misses or
// scratches in one of them loses at least 0.0375 (an eighth of -0.3), more
// than any clean stroke's tip costs here (under 0.03; up to 0.11 with the
// plain preference above, which would take a centre-ball stroke that
// scratches a tenth hard over a clean one with draw and side).
const GAME_BALL_PLAIN = 0.02;
const GAME_BALL = { plain: GAME_BALL_PLAIN, plainSide: GAME_BALL_PLAIN, aimErr: 0.1 * Math.PI / 180,
                    finalists: 3, maxSims: 30 };
// A pot whose every stroke loses the game is no option: up to this many
// other pots are played out in its place before the plan gives up.
const RETRIES = 2;
// Work per step, in ms.
const BUDGET_MS = 6;

const on = b => b.onTable && !b.fallen;

class RackPlan {
    /** The plan from here for `ctx` (targets, rules, as a match hands the
        AI), pots judged for `judge` (an error profile), the `shots`
        likeliest pots on the table planned. `search` is the shadow search's
        settings (null plays the plan's own stroke); `userElev` the stick's
        raise (0 for the AI, null for no stick). `roots`: the balls the first
        pot may be on, if not every target (the A key's aimed ball). `minP`:
        the pot chance the stroke on the table must keep (ThinkAhead's bar;
        the shadow search holds its strokes to it too). */
    constructor(advisor, ctx, { judge, shots = 5, search = SEARCH, userElev = 0, roots = null, minP = 0 }){
        this.advisor = advisor;
        this.game = advisor.game;
        this.judge = judge;
        this.minP = minP;
        this.runs = this.runSets(ctx);
        this.links = new Map();   // ball id → Map(next ball id → link)
        this.memo = new Map();
        this.done = false;
        this.best = null;
        this.think = null;
        this.search = null;
        // The pots the shadow search found no way to play without losing
        // (8-ball, where the 8 down early or with the cue ball loses).
        this.refused = new Set();
        // Whether a stroke the shadow search played sank the 8 before its
        // turn (for the A key's warning).
        this.sankEight = false;
        this.eightBall = !!(ctx.rules && ctx.rules.id === '8ball');
        this.flow = this.work(ctx, { shots, search, userElev, roots });
    }

    /** One slice of the plan. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
        const t0 = performance.now();
        for (;;){
            const r = this.flow.next();
            if (r.done){
                this.best = r.value;
                this.done = true;
                return false;
            }
            if (r.value === 'frame' || performance.now() - t0 > BUDGET_MS) return true;
        }
    }

    /** The plan, as a generator: links, then the shot on the table, its
        stroke then played out by the shadow search (searchFor). Its value is
        ThinkAhead's answer ({ shot, x, y, elev, power, aimDir, rest, worth,
        plan, searched }) with the planned `order` (ball ids), or null with
        no pot. A searched answer also carries the stroke's runs a tenth
        soft and hard (`soft`, `hard`: PositionSearch's scores). */
    *work(ctx, { shots, search, userElev, roots }){
        if (this.runs){
            for (const run of this.runs){
                const all = [...run.free, ...run.tail];
                for (const a of all){
                    if (a === all[all.length - 1]) continue;   // the game ball leads nowhere
                    const nexts = run.free.length ? [...run.free, ...run.tail].filter(b => b !== a)
                                                  : run.tail.slice(run.tail.indexOf(a) + 1);
                    if (!this.links.has(a.id)) this.links.set(a.id, new Map());
                    for (const pocket of this.game.gameState.aimAssist.pockets){
                        this.zoneLinks(a, pocket, nexts);
                        yield;
                    }
                }
            }
        }
        yield 'frame';
        const think = this.think = new ThinkAhead(this.advisor,
            { targets: ctx.targets, nextFor: this.runs ? b => this.next(b) : ctx.nextFor, rules: ctx.rules },
            { judge: this.judge, shots, minP: this.minP, userElev, search: null, roots,
              leaf: this.runs ? (cue, live) => this.leaf(cue, live) : null });
        yield 'frame';
        while (think.step()) yield 'frame';
        let best = think.best;
        if (!best) return null;
        while (search && (best.rest || !think.pick.after.length)){
            const pick = think.pick;
            const s = this.search = this.searchFor(think, ctx.rules, search, userElev);
            yield 'frame';
            while (s.step()) yield 'frame';
            const b = s.best;
            if (!this.loses(s, pick)){
                if (b){
                    best = { ...best, x: b.x, y: b.y, elev: b.elev, power: b.power, pi: b.pi, aimDir: b.aimDir,
                             rest: b.rest, worth: b.worth ?? best.worth, plan: b.plan || best.plan, searched: true,
                             soft: b.soft, hard: b.hard };
                }
                break;
            }
            // Every stroke on it loses: the next best pot ThinkAhead
            // planned, if any is left to try.
            this.refused.add(pick.shot);
            const next = this.refused.size <= RETRIES ? this.nextPick(think) : null;
            if (!next) return null;
            think.pick = next;
            best = { shot: next.shot, x: 0, y: next.y, elev: next.elev, power: next.power, pi: next.pi,
                     aimDir: next.shot.aimDir, rest: next.rest, worth: next.worth, plan: next.plan, searched: false };
        }
        return { ...best, order: this.order(best) };
    }

    /** 8-ball: did shadow search `s` on `pick` find only strokes that lose
        the game? Its best sinks the 8 before its turn (worth -1, see
        searchFor), or on the 8 no stroke potted it cleanly and one that
        potted it took the cue ball in too. */
    loses(s, pick){
        if (s.best) return s.best.worth < 0;
        if (!this.eightBall || pick.after.length) return false;
        return s.tried.some(t => t.potted && t.scratch);
    }

    /** ThinkAhead's best planned pot not yet refused, or null. */
    nextPick(think){
        let top = null;
        for (const c of think.byShot.values()){
            if (!this.refused.has(c.shot) && (!top || c.rank > top.rank)) top = c;
        }
        return top;
    }

    /** The shadow search on the planned pot (PositionSearch), every leave
        it finds judged as the plan judges one, three balls ahead (the pot's
        own chance from here, then ThinkAhead's plan from where the cue ball
        stops). A stroke that loses the game (the 8 down before its turn) is
        no option, nor, when the planned pot clears `minP`, a stroke under
        it. The game ball needs only a clean pot: no scratch. */
    searchFor(think, rules, search, userElev){
        const shot = think.pick.shot, after = think.pick.after, mode = this.game.mode;
        const barred = this.minP > 0 && think.pick.p >= this.minP;
        const ahead = after.length ? (rest, c) => {
            if (this.lost(shot)){
                this.sankEight = true;
                return { reply: null, worth: -1, plan: [], p: 0 };
            }
            const p = potChance(shot, this.judge, { pace: c.power, x: c.x, y: c.y, elev: c.elev, mode }).p;
            const v = think.from(rest, [shot.ball], () => think.value(rest, after, 1, shot.ball));
            const worth = barred && p < this.minP ? -1 : think.worth(p, shot.ball, v.value, true);
            return { reply: v.plan.length ? v.plan[0].shot : null, worth, plan: v.plan, p };
        } : null;
        // The game ball needs only a clean pot (GAME_BALL).
        const set = after.length ? search : { ...search, ...GAME_BALL };
        return new PositionSearch(this.game, shot, after, rules, set, userElev, this.judge, ahead);
    }

    /** 8-ball: did the stroke on `shot` sink the 8 before its turn (a lost
        game)? The table as a shadow simulation left it. */
    lost(shot){
        if (!this.runs) return false;
        const run = this.runOf(shot.ball);
        const game = run && run.free.length ? run.tail[run.tail.length - 1] : null;
        return !!game && game.id === 8 && !on(game) && shot.ball !== game;
    }

    /** The runs the plan goes through, or null for rules it doesn't know.
        [{ free: balls in any order, tail: balls after them in order, the
        game ball last }]. */
    runSets(ctx){
        const rules = ctx.rules;
        const balls = this.game.balls.filter(b => b.id > 0 && on(b));
        if (rules && rules.id === '9ball') return [{ free: [], tail: balls.sort((a, b) => a.id - b.id) }];
        if (!rules || rules.id !== '8ball') return null;
        const eight = balls.filter(b => b.id === 8);
        if (!eight.length) return null;
        const runs = [];
        if (ctx.targets.some(b => b.id < 8)) runs.push({ free: balls.filter(b => b.id < 8), tail: eight });
        if (ctx.targets.some(b => b.id > 8)) runs.push({ free: balls.filter(b => b.id > 8), tail: eight });
        if (!runs.length) runs.push({ free: [], tail: eight });
        return runs;
    }

    /** The run `ball` belongs to (the 8: the first). */
    runOf(ball){
        return this.runs.find(r => r.free.includes(ball)) || this.runs.find(r => r.tail.includes(ball));
    }

    /** What is on once `ball` drops, the planned balls already off the
        table: the rest of its group, else the next in order. */
    next(ball){
        const run = this.runOf(ball);
        if (!run || ball === run.tail[run.tail.length - 1]) return [];
        const free = run.free.filter(b => b !== ball && on(b));
        if (free.length) return free;
        const tail = run.tail.filter(b => b !== ball && on(b));
        return tail.length ? [tail[0]] : [];
    }

    /** The links from `a` for one pocket: from each spot of a's zone for
        it, the best stroke's chance on each of `nexts`; the zone's average
        is kept when it beats another pocket's. */
    zoneLinks(a, pocket, nexts){
        const game = this.game, R = Ball.RADIUS;
        const assist = game.gameState.aimAssist;
        const ax = a.mesh.position.x, az = a.mesh.position.z;
        let ux = ax - pocket.x, uz = az - pocket.z;
        const len = Math.hypot(ux, uz);
        if (len < 1e-6) return;
        ux /= len; uz /= len;
        const gx = ax + 2 * R * ux, gz = az + 2 * R * uz;
        const cue = game.cueball.mesh.position;
        const saved = cue.clone();
        const wasFallen = a.fallen, wasOn = a.onTable;
        const sums = new Map(nexts.map(b => [b, 0]));
        let spots = 0;
        try {
            for (const cut of ZONE_CUTS){
                const c = Math.cos(cut), s = Math.sin(cut);
                const sx = gx + ZONE_DIST * (ux * c - uz * s), sz = gz + ZONE_DIST * (ux * s + uz * c);
                if (Math.abs(sx) > RAIL_X || Math.abs(sz) > RAIL_Z) continue;
                if (game.balls.some(b => b !== game.cueball && on(b) &&
                                         Math.hypot(b.mesh.position.x - sx, b.mesh.position.z - sz) < 2 * R)) continue;
                cue.set(sx, R, sz);
                const shot = assist.candidates([a], false, undefined, false).find(sh => sh.pocket === pocket);
                if (!shot) continue;
                const strokes = this.advisor.positionStrokes(shot, ZONE_TIPS, ZONE_MULTS).filter(st => !st.pocketed);
                if (!strokes.length) continue;
                spots++;
                a.fallen = true;
                a.onTable = false;
                for (const b of nexts){
                    let top = 0;
                    for (const st of strokes){
                        cue.set(st.rest.x, R, st.rest.z);
                        const ch = ballChance(game, b, st.rest, this.judge);
                        if (ch && ch.p > top) top = ch.p;
                    }
                    sums.set(b, sums.get(b) + top);
                }
                a.fallen = wasFallen;
                a.onTable = wasOn;
            }
        } finally {
            a.fallen = wasFallen;
            a.onTable = wasOn;
            cue.copy(saved);
        }
        if (!spots) return;
        const links = this.links.get(a.id);
        for (const b of nexts){
            const v = sums.get(b) / spots;
            if (v > (links.get(b.id) || 0)) links.set(b.id, v);
        }
    }

    /** The link from `a` to `b` (0 when none was found). */
    link(a, b){
        const l = this.links.get(a.id);
        return (l && l.get(b.id)) || 0;
    }

    /** The rest of the run once `after` is down (the cue ball in its zone),
        with `left` (balls of its run still on the table) to come: the best
        order of them, each worth its link times (1 + what follows), the
        game ball WIN_VALUE. Returns { value, next } (next: the ball to
        play after `after`, or null). */
    rest(run, after, left){
        let mask = 0;
        for (const b of left) mask |= 1 << b.id;
        const key = after.id * 65536 + mask;
        const known = this.memo.get(key);
        if (known) return known;
        const last = run.tail[run.tail.length - 1];
        let best = { value: 0, next: null };
        const free = left.filter(b => run.free.includes(b));
        const choices = free.length ? free : left.filter(b => run.tail.includes(b)).slice(0, 1);
        for (const b of choices){
            const l = this.link(after, b);
            const v = b === last ? l * WIN_VALUE : l * (1 + this.rest(run, b, left.filter(x => x !== b)).value);
            if (v > best.value) best = { value: v, next: b };
        }
        this.memo.set(key, best);
        return best;
    }

    /** ThinkAhead's last leave: from cue-ball spot `cue` (the mesh is
        there), each of `live` (the balls on) worth its pot chance times
        (1 + the rest of the rack after it), the game ball WIN_VALUE. The best
        of them. */
    leaf(cue, live){
        let best = { value: 0, plan: [] };
        for (const b of live){
            const run = this.runOf(b);
            const ch = run && ballChance(this.game, b, cue, this.judge);
            if (!ch) continue;
            const last = run.tail[run.tail.length - 1];
            const left = [...run.free, ...run.tail].filter(x => x !== b && on(x));
            const v = b === last ? ch.p * WIN_VALUE : ch.p * (1 + this.rest(run, b, left).value);
            if (v > best.value) best = { value: v, plan: [{ shot: ch.shot, p: ch.p }] };
        }
        return best;
    }

    /** The planned order, ball ids: the pot on the table, the balls
        ThinkAhead planned after it, then the rest of the rack's best order. */
    order(best){
        const ids = [best.shot.ball.id, ...best.plan.map(s => s.shot.ball.id)];
        if (!this.runs) return ids;
        const balls = ids.map(id => this.game.balls.find(b => b.id === id));
        const lastPlanned = balls[balls.length - 1];
        const run = this.runOf(lastPlanned);
        if (!run) return ids;
        let left = [...run.free, ...run.tail].filter(b => on(b) && !balls.includes(b));
        let after = lastPlanned;
        while (left.length && after !== run.tail[run.tail.length - 1]){
            const { next } = this.rest(run, after, left);
            if (!next) break;
            ids.push(next.id);
            left = left.filter(b => b !== next);
            after = next;
        }
        return ids;
    }
}

export { RackPlan };
