import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE } from '../physics/tuning.js';
import { strengthFor } from '../physics/ClothPath.js';
import { playableStroke } from '../physics/CueReach.js';
import { withResult, SearchSims } from '../physics/ShadowSim.js';
import { LEAVE_JUDGE, leaveValue } from './ShotOdds.js';

// The strokes tried on each ball: the cue ball's line full on it and passing
// LINES ball widths to either side (a cut of about 24 degrees), at PACES
// (m/s, the cue ball's speed at the contact: a touch, a roll, firm), with
// the tip at TIPS (spin-pad units: a little draw so a full hit stops the cue
// ball near the contact, and centre). All estimates. The spray's own stroke
// (full on, centre ball, as hard as the cue goes) is tried too, so a blast
// that the simulation says pots a ball of the shooter's own, and keeps
// doing so a little off pace and line, can still win.
const LINES = [0, 0.4, -0.4];
const PACES = [0.5, 1.0, 2.0];
const TIPS = [-0.6, 0];
// The nearest few legal balls the cue ball can reach are tried.
const BALLS = 2;
// The best few are re-run a tenth softer and harder (as PositionSearch checks
// its finalists) and turned AIM_ERR either way (0.1 degrees, about three
// times the pro's aim error): a stroke that only works at the exact pace and
// line is no stroke. On a ball hanging in the jaws a full hit is so touchy
// (the cue ball can follow either side of it) that the best two often fail
// this, so four are checked.
const FINALISTS = 4;
const PACE_ERR = 0.1;
const AIM_ERR = 0.1 * Math.PI / 180;
const OFF_RUNS = [{ k: 1 - PACE_ERR, a: 0 }, { k: 1 + PACE_ERR, a: 0 }, { k: 1, a: AIM_ERR }, { k: 1, a: -AIM_ERR }];
// How each outcome scores. A win or a pot of the shooter's own (the turn
// goes on) beats any legal miss, which beats a foul, which beats losing the
// game; within a kind, by what the table leaves (the shooter's own chances
// after a pot, the opponent's after a miss, judged as LEAVE_JUDGE).
const SCORE = { win: 10, stay: 2, pass: 0, foul: -5, lose: -10 };

/**
 * The pro's last resort in 8-ball, when nothing is on to pot and no safety
 * was found (often a ball hanging in a pocket's jaws, past the cushion line,
 * where the aim assist sees no pot and every full hit sinks it). Rather
 * than blast a ball as hard as it can and hope (ShotAdvisor.planSpray), it
 * plays a few plain strokes on the nearest legal balls, and the blast
 * itself, through the shadow simulation and judges each by the 8-ball
 * rules: the 8 down early, or down
 * with the cue ball, loses the game; a scratch, no contact or the wrong ball
 * first is a foul; a ball of the shooter's own down keeps the turn; the 8
 * down cleanly when it is the ball on wins. The best four are re-run a
 * tenth soft and hard and a little off line. Each step() plays simulations
 * for a few milliseconds (SearchSims), so the game keeps drawing.
 */
class ContactSearch {
    /** `targets`: the legal balls (the 8 alone once the group is down);
        `opponents`: the balls the opponent is on. */
    constructor(game, targets, opponents){
        this.game = game;
        this.targets = targets.filter(b => b.onTable && !b.fallen);
        this.opponents = opponents;
        this.legal = new Set(this.targets.map(b => b.id));
        this.onEight = this.targets.length === 1 && this.targets[0].id === 8;
        this.sims = new SearchSims(game);
        this.results = [];
        this.queue = this.strokes();
        this.phase = 'strokes';
        this.done = false;
        this.best = null;
    }

    /** Every stroke to try, nearest ball first on each line. */
    strokes(){
        const game = this.game, cue = game.cueball, assist = game.gameState.aimAssist;
        const D = 2 * Ball.RADIUS;
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const balls = this.targets
            .map(b => ({ b, d: Math.hypot(b.mesh.position.x - Q.x, b.mesh.position.z - Q.z) }))
            .sort((a, b) => a.d - b.d);
        const out = [];
        let reached = 0;
        for (const { b, d } of balls){
            if (reached >= BALLS) break;
            const wx = (b.mesh.position.x - Q.x) / d, wz = (b.mesh.position.z - Q.z) / d;
            let any = false;
            for (const off of LINES){
                // Frozen to the cue ball: only the full line.
                if (d < D + 0.01 && off !== 0) continue;
                // The line turned so it passes `off` ball widths beside the
                // ball's centre; it meets the ball `reach` along.
                const a = Math.asin(Math.max(-1, Math.min(1, off * D / d)));
                const c = Math.cos(a), s = Math.sin(a);
                const dir = { x: wx * c - wz * s, z: wx * s + wz * c };
                const reach = Math.max(0, d * c - Math.sqrt(Math.max(0, D * D - d * d * s * s)));
                if (reach > 0.01 && assist.sweepBlocked(Q, dir, reach, [cue, b])) continue;
                any = true;
                for (const v of PACES){
                    for (const tip of TIPS){
                        const st = playableStroke(game, Q, dir, 0, tip);
                        const impulse = Math.min(MAX_IMPULSE, strengthFor(v, { x: 0, y: st.y, elev: st.elev }, reach));
                        out.push({ ball: b, off, dir, impulse, y: st.y, elev: st.elev });
                    }
                }
                if (off === 0){
                    const st = playableStroke(game, Q, dir, 0, 0);
                    out.push({ ball: b, off, dir, impulse: MAX_IMPULSE, y: st.y, elev: st.elev });
                }
            }
            if (any) reached++;
        }
        // Line by line, so the full hits on every ball come first.
        return LINES.flatMap(off => out.filter(s => s.off === off));
    }

    /** One frame's work. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
        return this.sims.step(() => this.nextWork());
    }

    /** The next simulation (its result scored by `judge`), on to the off
        runs once every stroke is in, or the answer. False once over. */
    nextWork(){
        const c = this.queue.shift();
        if (!c){
            if (this.phase === 'strokes'){
                this.phase = 'robust';
                const top = [...this.results].sort((a, b) => b.score - a.score).slice(0, FINALISTS);
                for (const f of top){
                    f.offRuns = [];
                    for (const { k, a } of OFF_RUNS){
                        const ca = Math.cos(a), sa = Math.sin(a);
                        this.queue.push({ robust: f, impulse: Math.min(MAX_IMPULSE, f.impulse * k),
                                          dir: { x: f.dir.x * ca - f.dir.z * sa, z: f.dir.x * sa + f.dir.z * ca } });
                    }
                }
                if (this.queue.length) return true;
            }
            return this.finish();
        }
        const s = c.robust || c;
        this.sims.play({ dir: c.dir, impulse: c.impulse, spin: { x: 0, y: s.y }, elev: s.elev }, {}, r => {
            const score = this.judge(r);
            if (c.robust) c.robust.offRuns.push(score);
            else this.results.push({ ...c, score });
        });
        return true;
    }

    /** What simulation `r` scores: the outcome's kind (SCORE), plus or minus
        what the table it leaves offers. */
    judge(r){
        let kind;
        if (r.potted.includes(8)) kind = this.onEight && !r.scratch ? 'win' : 'lose';
        else if (r.scratch || r.firstContact === null || !this.legal.has(r.firstContact)) kind = 'foul';
        else kind = r.potted.some(id => this.legal.has(id)) ? 'stay' : 'pass';
        if (kind === 'stay'){
            const own = this.targets.filter(b => !r.potted.includes(b.id));
            const left = withResult(this.game, r, () => leaveValue(this.game, own, r.cueRest, LEAVE_JUDGE));
            return SCORE.stay + left.value;
        }
        if (kind === 'pass'){
            const theirs = this.opponents.filter(b => b.onTable && !b.fallen && !r.potted.includes(b.id));
            const left = withResult(this.game, r, () => leaveValue(this.game, theirs, r.cueRest, LEAVE_JUDGE));
            return SCORE.pass - left.value;
        }
        return SCORE[kind];
    }

    /** The best of the finalists, each worth half its own score and half
        the average of its off runs; null with nothing tried. */
    finish(){
        this.done = true;
        const worth = c => 0.5 * c.score + 0.5 * c.offRuns.reduce((a, b) => a + b, 0) / c.offRuns.length;
        let top = null;
        for (const c of this.results){
            if (c.offRuns && (!top || worth(c) > worth(top))) top = c;
        }
        this.best = top && { ball: top.ball, dir: top.dir, power: top.impulse / MAX_IMPULSE, x: 0, y: top.y,
                             elev: top.elev, score: worth(top) };
        return false;
    }
}

export { ContactSearch };
