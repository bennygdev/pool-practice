import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE } from '../physics/tuning.js';
import { withResult, SearchSims } from '../physics/ShadowSim.js';
import { strengthFor } from '../physics/ClothPath.js';
import { playableStroke, strokeComfort } from '../physics/CueReach.js';
import { leaveValue } from './ShotOdds.js';
import { snookerPotsLegal } from './EscapeSearch.js';
import { isRed } from '../match/SnookerSpec.js';

// The full search, for the player's A key. The AI's quicker set is below.
// The pad's edge is the miscue limit, so the tips go all the way to it.
const FULL = {
    tips: [-1, -0.5, 0, 0.5, 1],
    powerMults: [1, 1.4, 1.9],
    sideSeeds: 3,           // the best centre-ball candidates that also get side tried
    finalists: 4,           // the best of everything, re-run softer and harder
    maxSims: 34,            // hard ceiling on shadow runs per search
    // The game's own step rate throughout, so the leave it promises is the
    // leave the table gives: within a fraction of a mm, where the coarse
    // roll-out can miss by ~9 cm (enough, off a touchy cushion, to lose the
    // next shot). Costs ~1.5–2.5 s a search.
    sim: { coarse: false },
};
// The AI's quicker set, so it doesn't stall before every shot.
const QUICK = {
    tips: [-1, 0, 1],
    powerMults: [1, 1.5],
    sideSeeds: 2,
    finalists: 2,
    maxSims: 18,
};
const SIDES = [-0.6, 0.6];
// Side with full draw or follow would leave the pad's circle, so side
// candidates hold the height to this.
const SIDE_MAX_Y = 0.8;
const POCKET_ZONE = 0.16;   // a rest this close to a pocket risks a scratch
// Finalists are re-run this much softer and harder, since a leave that only
// works at the exact pace is no leave. A miss, scratch or snooker either side
// scores MISS_SCORE.
const PACE_ERR = 0.1;
const MISS_SCORE = -0.3;

/**
 * Position search: for a pot (an AimAssist shot) and the balls the shooter is
 * on next, find the tip, side and pace that make the pot AND leave the best
 * next shot, by playing each candidate through the shadow simulation.
 *
 * Every candidate is a stroke the cue can play from where the cue ball sits:
 * a rail or ball behind lifts the tip out of the blocked zone and raises the
 * cue (CueReach.playableStroke), and the simulation is given that elevation,
 * so the leave it promises is the leave the stroke gives.
 *
 * Centre-ball candidates go first (tip heights × paces), then side english on
 * the best few, then the finalists re-run a tenth softer and harder. A
 * candidate whose object ball misses gets one aim correction from its
 * simulated departure (the object ball swings d/2R times as far as the cue
 * line); a correction that pots is reused at the same pace and side. Each
 * step() plays its simulations for a few milliseconds (SearchSims), so the
 * game keeps rendering.
 */
class PositionSearch {
    /** `userElev` is the elevation the stick is raised to (the AI never
        raises it); null means no stick, so any tip on a level cue. With a
        `judge` (an error profile, ShotOdds.leaveValue) a leave is worth the
        pot chances it offers rather than the best pot's score. With `ahead`
        (the coach's ThinkAhead), a stroke is worth its own pot chance and
        what its leave offers over the next few balls:
        ahead(cueRest, stroke) → { reply, worth, plan, p (the stroke's) }. */
    constructor(game, shot, nextBalls, rules, profile = FULL, userElev = 0, judge = null, ahead = null){
        this.game = game;
        this.shot = shot;
        this.next = (nextBalls || []).filter(b => !b.fallen);
        this.rules = rules;
        this.profile = profile;
        this.userElev = userElev;
        this.judge = judge;
        this.ahead = ahead;
        // Snooker: a pot only counts when the stroke is legal (the ball on
        // hit first, nothing else not on dropping); with a free ball, the
        // real ball on (rule 12).
        this.snooker = game.onSnooker;
        this.freeOn = this.snooker && rules && rules.id === 'snooker' && rules.freeBall ? rules.ballOn().ids : null;
        const q = game.cueball.mesh.position;
        this.cueFrom = { x: q.x, z: q.z };
        this.queue = [];
        this.results = [];
        // Every stroke simulated and what it did, potted or not, so a
        // choice can be explained against the strokes it beat.
        this.tried = [];
        this.simulated = 0;
        this.phase = 'centre';
        this.done = false;
        this.best = null;
        this.sims = new SearchSims(game);
        // Aim that potted at a given pace and side, keyed `${power}|${x}`.
        this.aimFix = new Map();

        // An off-centre hit leaves slower and draw wears off on the way, so
        // each tip gets the stroke that keeps the pot's pace. A tip the cue
        // can't reach becomes the nearest one it can (often a repeat).
        profile.powerMults.forEach((m, pi) => {
            for (const tip of profile.tips){
                const st = this.stroke(shot.aimDir, 0, tip);
                const power = this.powerFor(st, m);
                if (power === null) continue;
                if (this.queue.some(q => q.y === st.y && q.power === power)) continue;
                this.queue.push({ x: 0, y: st.y, elev: st.elev, power, pi,
                                  aimDir: { x: shot.aimDir.x, z: shot.aimDir.z }, corrected: false });
            }
        });
    }

    /** The stroke the cue plays for tip (x, y) along `aimDir`. */
    stroke(aimDir, x, y){
        return playableStroke(this.game, this.cueFrom, aimDir, x, y, this.userElev);
    }

    /** The power (0-1) for stroke `st` (tip and elevation) that brings the
        cue ball to the contact at the pot's pace, times `m`. Null if even a
        full stroke can't. */
    powerFor(st, m){
        const base = strengthFor(this.shot.vContact, { x: st.x, y: st.y, elev: st.elev },
                                 this.shot.dCue) / MAX_IMPULSE;
        return base > 1 ? null : Math.min(1, base * m);
    }

    static get FULL(){ return FULL; }
    static get QUICK(){ return QUICK; }

    /** One frame's work on the candidates. Returns true while there is
        more to do. */
    step(){
        if (this.done) return false;
        return this.sims.step(() => this.nextWork());
    }

    /** The next piece of work: on to the next phase, a candidate's
        simulation (its result read by `ran`), or the answer. False once
        the search is over. */
    nextWork(){
        const max = this.profile.maxSims;
        const c = this.queue.shift();
        if (!c || this.simulated >= max){
            if (this.phase === 'centre' && this.simulated < max){
                this.phase = 'side';
                this.queueSides();
                if (this.queue.length) return true;
            }
            if (this.phase === 'side' && this.simulated < max){
                this.phase = 'robust';
                this.queueRobust();
                if (this.queue.length) return true;
            }
            return this.finish();
        }

        if (c.robust) return this.stepRobust(c);

        // Start from the aim that already potted at this pace and side.
        const key = `${c.power}|${c.x}`;
        if (!c.corrected && this.aimFix.has(key)){
            c.aimDir = this.aimFix.get(key);
            c.corrected = true;
        }

        // The stroke along this aim (a corrected aim can move the stick).
        const st = this.stroke(c.aimDir, c.x, c.y);
        c.x = st.x; c.y = st.y; c.elev = st.elev;
        this.sims.play({ dir: c.aimDir, impulse: c.power * MAX_IMPULSE, spin: { x: c.x, y: c.y }, elev: c.elev },
                       this.profile.sim || {}, r => this.ran(c, key, r));
        return true;
    }

    /** Candidate `c`'s simulation `r` is in (`key` its pace and side): log
        it, queue an aim correction for a near miss, score a pot. */
    ran(c, key, r){
        this.simulated++;
        const potted = this.pottedInPocket(r);
        this.tried.push({ x: c.x, y: c.y, power: c.power, pi: c.pi, potted, scratch: r.scratch,
                          scratchAt: r.scratch ? r.dropAt.get(0) || null : null, rest: r.cueRest });
        if (!potted && !r.scratch && !c.corrected){
            const fix = this.correction(r);
            if (fix){
                this.queue.unshift({ ...c, aimDir: fix, corrected: true });
                return;
            }
        }
        if (!potted && c.corrected && !this.aimFix.has(key)){
            // Corrected and still no pot: tip height won't fix it, so drop the
            // rest of the queue at this pace and side.
            this.queue = this.queue.filter(q => !(q.power === c.power && q.x === c.x));
        }
        if (potted && !r.scratch){
            if (c.corrected && !this.aimFix.has(key)) this.aimFix.set(key, c.aimDir);
            const scored = this.score(c, r);
            this.results.push({ ...c, ...scored, rest: r.cueRest });
        }
    }

    /** The shot's ball went down in the pocket the shot is for. */
    pottedInPocket(r){
        if (!r.potted.includes(this.shot.ball.id)) return false;
        if (this.snooker && !this.snookerLegal(r)) return false;
        const at = r.dropAt && r.dropAt.get(this.shot.ball.id);
        if (!at) return true;
        let nearest = null, best = Infinity;
        for (const p of this.game.gameState.aimAssist.pockets){
            const d = Math.hypot(p.x - at.x, p.z - at.z);
            if (d < best){ best = d; nearest = p; }
        }
        return nearest === this.shot.pocket;
    }

    /** Snooker: was the stroke in `r` legal for this pot? The cue ball hit
        the shot's ball first (any red when it is a red), and only balls
        that may drop with it dropped (EscapeSearch.snookerPotsLegal). */
    snookerLegal(r){
        const id = this.shot.ball.id, first = r.firstContact;
        if (first !== id && !(isRed(id) && isRed(first))) return false;
        return snookerPotsLegal(first, r.potted, this.freeOn);
    }

    /** The aim that would have sent the object ball down the pot line, from
        how far off it actually set off. Null when the sim never moved it. */
    correction(r){
        const dep = r.objDeparture.get(this.shot.ball.id);
        if (!dep) return null;
        const C = this.shot.objectPath[0], P = this.shot.objectPath[1];
        let wx = P.x - C.x, wz = P.z - C.z;
        const wl = Math.hypot(wx, wz) || 1;
        wx /= wl; wz /= wl;
        // Signed angle from the wanted line to the actual departure.
        const err = Math.atan2(wx * dep.z - wz * dep.x, wx * dep.x + wz * dep.z);
        if (Math.abs(err) > 0.35) return null; // not a near miss
        const q = this.shot.cuePath[0], gpt = this.shot.cuePath[1];
        const dCue = Math.max(0.05, Math.hypot(gpt.x - q.x, gpt.z - q.z));
        // An aim turned one way sends the object ball the other way.
        const delta = err * (2 * Ball.RADIUS) / dCue;
        const a = this.shot.aimDir;
        const cp = Math.cos(delta), sp = Math.sin(delta);
        return { x: a.x * cp - a.z * sp, z: a.x * sp + a.z * cp };
    }

    /** Score a potting candidate by the shot it leaves on the next ball from
        the simulated rest, with the table as the simulation left it, less
        when that shot is awkward to cue. Softer, plainer strokes win ties
        (a profile's `plain` and `plainSide` set the cost of each unit of
        height and side); a rest by a pocket mouth is punished. */
    score(c, r){
        const assist = this.game.gameState.aimAssist;
        let reply = null, worth = 0, plan = null, p = null;
        if (this.next.length){
            ({ reply, worth, plan = null, p = null } = withResult(this.game, r, () => this.leave(r, c)));
        }
        const { plain = 0.02, plainSide = plain } = this.profile;
        let score = (reply ? worth : (this.next.length ? -0.2 : 0))
                  - 0.02 * c.pi - plainSide * Math.abs(c.x) - plain * Math.abs(c.y);
        for (const p of assist.pockets){
            if (Math.hypot(r.cueRest.x - p.x, r.cueRest.z - p.z) < POCKET_ZONE) score -= 0.5;
        }
        return { score, reply, plan, worth, p };
    }

    /** The best shot on the next ball from the simulated rest, and its worth:
        its pot score, less for a cue ball on a cushion or behind a ball (with
        a judge: the pot chances the leave offers; with `ahead`, stroke `c`'s
        chance and what it offers over the next few balls). Call inside
        withResult. */
    leave(r, c){
        if (this.ahead) return this.ahead(r.cueRest, c);
        if (this.judge){
            const left = leaveValue(this.game, this.next, r.cueRest, this.judge);
            return { reply: left.best && left.best.shot, worth: left.value };
        }
        const reply = this.game.gameState.aimAssist.findBest(this.next);
        if (!reply) return { reply: null, worth: 0 };
        return { reply, worth: reply.score * strokeComfort(this.game, r.cueRest, reply.aimDir) };
    }

    /** Side english for the best few centre-ball candidates, starting from the
        aim that potted at their pace. Full draw or follow with side sits on
        the pad's rim; a cue that can't reach any real side skips it. */
    queueSides(){
        const seeds = [...this.results].sort((a, b) => b.score - a.score).slice(0, this.profile.sideSeeds);
        for (const s of seeds){
            for (const side of SIDES){
                const base = this.aimFix.get(`${s.power}|0`) || this.shot.aimDir;
                const y = Math.sign(s.y) * Math.min(Math.abs(s.y), SIDE_MAX_Y);
                const st = this.stroke(base, side, y);
                if (Math.abs(st.x) < 0.2) continue;
                const power = this.powerFor(st, this.profile.powerMults[s.pi]);
                if (power === null) continue;
                if (this.queue.some(q => q.x === st.x && q.y === st.y && q.power === power)) continue;
                this.queue.push({ x: st.x, y: st.y, elev: st.elev, power, pi: s.pi,
                                  aimDir: { x: base.x, z: base.z }, corrected: false });
            }
        }
    }

    /** The finalists: the best few results so far, each re-run a tenth
        softer and a tenth harder at the same aim and tip. A profile with
        `aimErr` (radians) also re-runs each that far off its line either
        way. */
    queueRobust(){
        const finalists = [...this.results].sort((a, b) => b.score - a.score)
            .slice(0, this.profile.finalists);
        const turn = this.profile.aimErr;
        for (const f of finalists){
            f.soft = null; f.hard = null;
            this.queue.push({ robust: true, of: f, side: 'soft', power: f.power * (1 - PACE_ERR) });
            this.queue.push({ robust: true, of: f, side: 'hard', power: Math.min(1, f.power * (1 + PACE_ERR)) });
            if (turn){
                f.left = null; f.right = null;
                this.queue.push({ robust: true, of: f, side: 'left', power: f.power, turn });
                this.queue.push({ robust: true, of: f, side: 'right', power: f.power, turn: -turn });
            }
        }
    }

    /** One off-pace (or off-line) run of a finalist: what it leaves when
        the player is a tenth out. A miss, scratch or snooker scores
        MISS_SCORE. */
    stepRobust(c){
        const f = c.of;
        let dir = f.aimDir;
        if (c.turn){
            const ct = Math.cos(c.turn), st = Math.sin(c.turn);
            dir = { x: dir.x * ct - dir.z * st, z: dir.x * st + dir.z * ct };
        }
        this.sims.play({ dir, impulse: c.power * MAX_IMPULSE, spin: { x: f.x, y: f.y }, elev: f.elev },
                       this.profile.sim || {}, r => {
            this.simulated++;
            const potted = this.pottedInPocket(r) && !r.scratch;
            let leave = MISS_SCORE;
            if (potted){
                const left = this.next.length ? withResult(this.game, r, () => this.leave(r, f)) : null;
                leave = left && left.reply ? left.worth : (this.next.length ? MISS_SCORE : 0);
            }
            f[c.side] = leave;
        });
        return true;
    }

    /** Half the on-pace leave, a quarter each for a tenth soft and hard
        (an eighth each with the off-line runs too). */
    robustScore(c){
        if (this.profile.aimErr) return 0.5 * c.score + 0.125 * (c.soft + c.hard + c.left + c.right);
        return 0.5 * c.score + 0.25 * c.soft + 0.25 * c.hard;
    }

    /** The answer comes from the finalists, the only candidates whose
        off-pace behaviour is known; without any, the nominal best. */
    finish(){
        this.done = true;
        const off = this.profile.aimErr ? ['soft', 'hard', 'left', 'right'] : ['soft', 'hard'];
        const checked = this.results.filter(c => off.every(k => typeof c[k] === 'number'));
        let top = null, topScore = -Infinity;
        if (checked.length){
            for (const c of checked){
                const s = this.robustScore(c);
                if (s > topScore){ topScore = s; top = c; }
            }
        } else {
            for (const c of this.results) if (!top || c.score > top.score) top = c;
        }
        this.best = top ? {
            x: top.x, y: top.y, elev: top.elev, power: top.power, pi: top.pi, aimDir: top.aimDir, rest: top.rest,
            next: top.reply, cutDeg: this.shot.cutDeg, label: this.shot.label, shot: this.shot,
            soft: top.soft, hard: top.hard, plan: top.plan, worth: top.worth,
        } : null;
        return false;
    }
}

export { PositionSearch };
