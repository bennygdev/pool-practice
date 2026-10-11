import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE } from '../physics/tuning.js';
import { simulateShot } from '../physics/ShadowSim.js';
import { isCloth } from '../physics/mode.js';
import { strengthFor } from '../physics/ClothPath.js';

// The full search, for the player's A key. The AI's quicker set is below.
// The new physics' pad reaches the miscue limit, so its tips go to the edge.
const FULL = {
    tips: [-0.7, -0.35, 0, 0.35, 0.7],
    clothTips: [-1, -0.5, 0, 0.5, 1],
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
    tips: [-0.7, 0, 0.7],
    clothTips: [-1, 0, 1],
    powerMults: [1, 1.5],
    sideSeeds: 2,
    finalists: 2,
    maxSims: 18,
};
const SIDES = [-0.6, 0.6];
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
 * Centre-ball candidates go first (tip heights × paces), then side english on
 * the best few, then the finalists re-run a tenth softer and harder. A
 * candidate whose object ball misses gets one aim correction from its
 * simulated departure (the object ball swings d/2R times as far as the cue
 * line); a correction that pots is reused at the same pace and side. One
 * simulation per step(), so the game keeps rendering.
 */
class PositionSearch {
    constructor(game, shot, nextBalls, rules, profile = FULL){
        this.game = game;
        this.shot = shot;
        this.next = (nextBalls || []).filter(b => !b.fallen);
        this.rules = rules;
        this.profile = profile;
        this.queue = [];
        this.results = [];
        this.simulated = 0;
        this.phase = 'centre';
        this.done = false;
        this.best = null;
        // Aim that potted at a given pace and side, keyed `${power}|${x}`.
        this.aimFix = new Map();

        // The new physics: an off-centre hit leaves slower and draw wears off
        // on the way, so each tip gets the stroke that keeps the pot's pace.
        this.cloth = isCloth() && !!shot.vContact;
        if (this.cloth){
            profile.powerMults.forEach((m, pi) => {
                for (const y of profile.clothTips){
                    const power = this.powerFor(0, y, m);
                    if (power === null) continue;
                    if (this.queue.some(q => q.y === y && q.power === power)) continue;
                    this.queue.push({ x: 0, y, power, pi,
                                      aimDir: { x: shot.aimDir.x, z: shot.aimDir.z }, corrected: false });
                }
            });
            return;
        }

        const powers = [];
        for (const m of profile.powerMults){
            const p = Math.min(1, shot.power * m);
            if (!powers.includes(p)) powers.push(p);
        }
        powers.forEach((power, pi) => {
            for (const y of profile.tips){
                this.queue.push({ x: 0, y, power, pi,
                                  aimDir: { x: shot.aimDir.x, z: shot.aimDir.z }, corrected: false });
            }
        });
    }

    /** New physics: the power (0-1) at tip (x, y) that brings the cue ball
        to the contact at the pot's pace, times `m`. Null if even a full
        stroke can't. */
    powerFor(x, y, m){
        const base = strengthFor(this.shot.vContact, { x, y }, this.shot.dCue) / MAX_IMPULSE;
        return base > 1 ? null : Math.min(1, base * m);
    }

    static get FULL(){ return FULL; }
    static get QUICK(){ return QUICK; }

    /** Simulate one candidate. Returns true while there is more to do. */
    step(){
        if (this.done) return false;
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

        const r = simulateShot(this.game, {
            dir: c.aimDir, impulse: c.power * MAX_IMPULSE, spin: { x: c.x, y: c.y } },
            this.profile.sim || {});
        this.simulated++;

        const potted = this.pottedInPocket(r);
        if (!potted && !r.scratch && !c.corrected){
            const fix = this.correction(r);
            if (fix){
                this.queue.unshift({ ...c, aimDir: fix, corrected: true });
                return true;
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
        return true;
    }

    /** The shot's ball went down in the pocket the shot is for. */
    pottedInPocket(r){
        if (!r.potted.includes(this.shot.ball.id)) return false;
        const at = r.dropAt && r.dropAt.get(this.shot.ball.id);
        if (!at) return true;
        let nearest = null, best = Infinity;
        for (const p of this.game.gameState.aimAssist.pockets){
            const d = Math.hypot(p.x - at.x, p.z - at.z);
            if (d < best){ best = d; nearest = p; }
        }
        return nearest === this.shot.pocket;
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
        the simulated rest, with the table as the simulation left it. Softer,
        plainer strokes win ties; a rest by a pocket mouth is punished. */
    score(c, r){
        const assist = this.game.gameState.aimAssist;
        let reply = null;
        if (this.next.length){
            reply = this.withTable(r, () => assist.findBest(this.next));
        }
        let score = (reply ? reply.score : (this.next.length ? -0.2 : 0))
                  - 0.02 * c.pi - 0.02 * Math.abs(c.x) - 0.02 * Math.abs(c.y);
        for (const p of assist.pockets){
            if (Math.hypot(r.cueRest.x - p.x, r.cueRest.z - p.z) < POCKET_ZONE) score -= 0.5;
        }
        return { score, reply };
    }

    /** Run `fn` with every ball's mesh where the simulation left it and the
        potted ones marked fallen, then put the meshes back. AimAssist reads
        mesh positions, so this is how it sees the leave. */
    withTable(r, fn){
        const saved = this.game.balls.map(b => ({ b, p: b.mesh.position.clone(), fallen: b.fallen }));
        for (const b of this.game.balls){
            if (b.id === 0){ b.mesh.position.set(r.cueRest.x, Ball.RADIUS, r.cueRest.z); continue; }
            if (r.potted.includes(b.id)){ b.fallen = true; continue; }
            const o = r.objRest.get(b.id);
            if (o) b.mesh.position.set(o.x, Ball.RADIUS, o.z);
        }
        try { return fn(); }
        finally { for (const s of saved){ s.b.mesh.position.copy(s.p); s.b.fallen = s.fallen; } }
    }

    /** Side english for the best few centre-ball candidates, starting from the
        aim that potted at their pace. */
    queueSides(){
        const seeds = [...this.results].sort((a, b) => b.score - a.score).slice(0, this.profile.sideSeeds);
        for (const s of seeds){
            for (const x of SIDES){
                const base = this.aimFix.get(`${s.power}|0`) || this.shot.aimDir;
                const power = this.cloth ? this.powerFor(x, s.y, this.profile.powerMults[s.pi]) : s.power;
                if (power === null) continue;
                this.queue.push({ x, y: s.y, power, pi: s.pi,
                                  aimDir: { x: base.x, z: base.z }, corrected: false });
            }
        }
    }

    /** The finalists: the best few results so far, each re-run a tenth
        softer and a tenth harder at the same aim and tip. */
    queueRobust(){
        const finalists = [...this.results].sort((a, b) => b.score - a.score)
            .slice(0, this.profile.finalists);
        for (const f of finalists){
            f.soft = null; f.hard = null;
            this.queue.push({ robust: true, of: f, side: 'soft', power: f.power * (1 - PACE_ERR) });
            this.queue.push({ robust: true, of: f, side: 'hard', power: Math.min(1, f.power * (1 + PACE_ERR)) });
        }
    }

    /** One off-pace run of a finalist: what it leaves when the player is a
        tenth out. A miss, scratch or snooker scores MISS_SCORE. */
    stepRobust(c){
        const f = c.of;
        const r = simulateShot(this.game, {
            dir: f.aimDir, impulse: c.power * MAX_IMPULSE, spin: { x: f.x, y: f.y } },
            this.profile.sim || {});
        this.simulated++;
        const potted = this.pottedInPocket(r) && !r.scratch;
        let leave = MISS_SCORE;
        if (potted){
            const reply = this.next.length ? this.withTable(r, () => this.game.gameState.aimAssist.findBest(this.next)) : null;
            leave = reply ? reply.score : (this.next.length ? MISS_SCORE : 0);
        }
        f[c.side] = leave;
        return true;
    }

    /** Half the on-pace leave, a quarter each for a tenth soft and hard. */
    robustScore(c){
        return 0.5 * c.score + 0.25 * c.soft + 0.25 * c.hard;
    }

    /** The answer comes from the finalists, the only candidates whose
        off-pace behaviour is known; without any, the nominal best. */

    finish(){
        this.done = true;
        const checked = this.results.filter(c => typeof c.soft === 'number' && typeof c.hard === 'number');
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
            x: top.x, y: top.y, power: top.power, aimDir: top.aimDir, rest: top.rest,
            next: top.reply, cutDeg: this.shot.cutDeg, label: this.shot.label, shot: this.shot,
            soft: top.soft, hard: top.hard,
        } : null;
        return false;
    }
}

export { PositionSearch };
