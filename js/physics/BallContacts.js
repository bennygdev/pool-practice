import { Ball } from './Ball.js';
import { ballCollision } from './Cloth.js';
import { burst } from './Cluster.js';
import { cushionBounce } from './Cushion.js';

/** A cushion's outline (nose(p) → { dist, n }) for a burst near `p`: where
    everything within `reach` of p faces the same straight stretch, that
    line, which gives the same answer for a fraction of the work in each
    microstep; near a jaw, the whole outline. */
function outlineNear(wall, p, reach){
    const R = Ball.RADIUS;
    const c = wall.nose(p), n = c.n;
    const ox = p.x - n.x * c.dist, oz = p.z - n.z * c.dist;   // on the nose
    const along = reach + R;
    for (const side of [-1, 1]){
        const q = { x: p.x - n.z * along * side, z: p.z + n.x * along * side };
        const e = wall.nose(q);
        if (Math.abs(e.n.x - n.x) > 1e-9 || Math.abs(e.n.z - n.z) > 1e-9) return wall.nose;
        if (Math.abs(e.dist - ((q.x - ox) * n.x + (q.z - oz) * n.z)) > 1e-9) return wall.nose;
    }
    return q => ({ dist: (q.x - ox) * n.x + (q.z - oz) * n.z, n });
}

/**
 * Ball-on-ball impacts, played out by hand in place of the engine's rigid
 * solve: two balls that meet get the measured impact (Cloth.ballCollision),
 * and three or more that meet within a step (a rack, a frozen cluster) are
 * played through Cluster.burst. Hooks the world's solver and its preStep;
 * Game calls resolvePairs() after each substep.
 */
class BallContacts {
    constructor(game){
        this.game = game;
        this.hits = [];
        this.preSolve = null;
        this.burstBodies = null;
        // Squeeze each pair was left with by the last step's burst (an impact
        // still under way), by body id pair: only that much overlap carries
        // into the next burst as stored spring. Likewise each ball on a
        // cushion (by body id and cushion), with the contact's damping, rub
        // and whether it has pushed yet (Cluster.burst).
        this.squeezed = new Map();
        this.pressed = new Map();
        // Every ball's state as the engine starts its solve (contacts found,
        // nothing applied yet), for resolveClusters to replay from.
        const solver = game.world.solver;
        const solve = solver.solve.bind(solver);
        solver.solve = (dt, world) => {
            this.preSolve = this.ballStates();
            return solve(dt, world);
        };
        game.world.addEventListener('preStep', () => this.resolveClusters());
    }

    /** A first contact between two balls, seen before the solve. Kept once
        per pair with both balls' incoming state, for resolvePairs to replace
        the engine's answer. */
    record(ball, e){
        const game = this.game;
        const other = game.balls.find(b => b.rigidBody === e.body) ||
                      (game.lagBall.rigidBody === e.body ? game.lagBall : null);
        if (!other || ball.rigidBody.id > other.rigidBody.id) return;
        const state = (b) => {
            const p = b.rigidBody.position, v = b.rigidBody.velocity, w = b.rigidBody.angularVelocity;
            return { p: { x: p.x, y: p.y, z: p.z }, v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z } };
        };
        this.hits.push({ a: ball, b: other, sa: state(ball), sb: state(other) });
    }

    /** Forget contacts recorded during a shadow simulation. */
    clear(){
        this.hits = [];
        this.squeezed = new Map();
        this.pressed = new Map();
    }

    /** The ball set is being replaced: forget every body of the old one. */
    reset(){
        this.clear();
        this.preSolve = null;
        this.burstBodies = null;
    }

    /** After each substep: two balls that met this step get the measured
        impact instead of the engine's, and are placed continuously in time
        like a cushion bounce. A ball touching two others at once (a rack, a
        frozen pair) keeps the engine's answer. */
    resolvePairs(){
        const hits = this.hits;
        if (!hits.length) return;
        this.hits = [];
        const world = this.game.world;
        const touches = new Map();
        for (const c of world.contacts){
            if (c.bi.material !== Ball.MATERIAL || c.bj.material !== Ball.MATERIAL) continue;
            touches.set(c.bi, (touches.get(c.bi) || 0) + 1);
            touches.set(c.bj, (touches.get(c.bj) || 0) + 1);
        }
        const dt = world.dt;
        const R = Ball.RADIUS;
        for (const { a, b, sa, sb } of hits){
            if (a.fallen || b.fallen) continue;
            if (touches.get(a.rigidBody) > 1 || touches.get(b.rigidBody) > 1) continue;
            const bursting = this.burstBodies;
            if (bursting && (bursting.has(a.rigidBody) || bursting.has(b.rigidBody))) continue; // a cluster
            if (Math.abs(sa.p.y - R) > 0.002 || Math.abs(sb.p.y - R) > 0.002) continue;
            // Back to the instant they touched: the line of centres there
            // sets the cut, not the overlapped one seen a fraction later.
            const dx = sb.p.x - sa.p.x, dz = sb.p.z - sa.p.z;
            const wx = sb.v.x - sa.v.x, wz = sb.v.z - sa.v.z;
            const ww = wx * wx + wz * wz, dw = dx * wx + dz * wz;
            const disc = dw * dw - ww * (dx * dx + dz * dz - 4 * R * R);
            if (ww < 1e-12 || disc < 0) continue;
            const tau = Math.min(dt, Math.max(0, (dw + Math.sqrt(disc)) / ww));
            const touch = (s) => ({ x: s.p.x - s.v.x * tau, y: s.p.y, z: s.p.z - s.v.z * tau });
            const pa = touch(sa), pb = touch(sb);
            const out = ballCollision(pa, sa.v, sa.w, pb, sb.v, sb.w);
            if (!out) continue;
            // Then on at the new velocities for the rest of the step.
            for (const [ball, p, v, w] of [[a, pa, out.v1, out.w1], [b, pb, out.v2, out.w2]]){
                const body = ball.rigidBody;
                const end = this.travel(ball, p, v, w, tau + dt);
                body.position.set(end.p.x, p.y, end.p.z);
                body.velocity.set(end.v.x, 0, end.v.z);
                body.angularVelocity.set(end.w.x, end.w.y, end.w.z);
                body.wakeUp();
            }
        }
    }

    /** Where a ball leaving a pair impact at `p` (velocity v, spin w) is `T`
        seconds on. A cushion it reaches on the way bounces it then and there
        (Cushion.js): placed straight on, a ball by a rail ended up sunk in
        the rubber, deeper than resolveCushion can rewind (or still touching
        the other ball, so not rewound at all), and the engine pushed it back
        out faster than it went in. Returns { p, v, w }. */
    travel(ball, p, v, w, T){
        const R = Ball.RADIUS;
        const walls = this.game.table.walls;
        for (let bounces = 0; bounces < 2; bounces++){
            const span = Math.hypot(v.x, v.z) * T;
            let first = null;
            for (const wall of walls){
                if (wall.nose(p).dist > R + span + 0.001) continue;
                // The first time in [0, T] the ball comes within R of this
                // cushion while heading into it: sampled, then halved down.
                const gap = t => wall.nose({ x: p.x + v.x * t, z: p.z + v.z * t });
                const into = c => c.n.x * v.x + c.n.z * v.z < -0.02;
                const samples = Math.max(4, Math.ceil(span / 0.002));
                let lo = 0, hi = null;
                const c0 = gap(0);
                if (c0.dist < R && into(c0)) hi = 0;
                for (let k = 1; hi === null && k <= samples; k++){
                    const t = T * k / samples;
                    const c = gap(t);
                    if (c.dist < R && into(c)) hi = t; else lo = t;
                }
                if (hi === null) continue;
                if (hi > 0){
                    for (let i = 0; i < 30; i++){
                        const mid = (lo + hi) / 2, c = gap(mid);
                        if (c.dist < R && into(c)) hi = mid; else lo = mid;
                    }
                }
                if (!first || hi < first.t) first = { t: hi, wall };
            }
            if (!first) break;
            const at = { x: p.x + v.x * first.t, z: p.z + v.z * first.t };
            const n = first.wall.nose(at).n;
            const out = cushionBounce(v, w, n);
            if (!out) break;
            this.reportCushion(ball, first.wall.rail, -(v.x * n.x + v.z * n.z));
            p = { x: at.x, y: p.y, z: at.z };
            v = out.v;
            w = out.w;
            T -= first.t;
        }
        return { p: { x: p.x + v.x * T, z: p.z + v.z * T }, v, w };
    }

    /** Position, velocity and spin of each ball on the bed, by body. */
    ballStates(){
        const game = this.game;
        const states = new Map();
        for (const ball of [...game.balls, game.lagBall]){
            if (ball.fallen || !ball.onTable) continue;
            const b = ball.rigidBody, p = b.position, v = b.velocity, w = b.angularVelocity;
            states.set(b, { p: { x: p.x, y: p.y, z: p.z }, v: { x: v.x, z: v.z }, w: { x: w.x, y: w.y, z: w.z } });
        }
        return states;
    }

    /** Three or more balls that can meet within this step (a moving ball
        reaching a rack or a frozen cluster, or the pack still pressed
        together) play the whole step out through Cluster.burst from their
        state before the solve, in place of the engine's single rigid solve.
        Caught a step ahead, so the contacts start inside the microsteps
        rather than from an overlap the engine already let happen. Cushions
        a member could reach go in with them (balls frozen on a rail, a
        cluster driven into one). A group off the bed keeps the engine's
        answer; two balls on their own are resolvePairs'. */
    resolveClusters(){
        this.burstBodies = null;
        const pre = this.preSolve;
        this.preSolve = null;
        const squeezed = this.squeezed, pressed = this.pressed;
        this.squeezed = new Map();
        this.pressed = new Map();
        if (!pre) return;

        const dt = this.game.world.dt;
        const R = Ball.RADIUS;
        const bodies = [...pre.keys()];
        const speed = b => Math.hypot(pre.get(b).v.x, pre.get(b).v.z);
        const moving = bodies.filter(b => speed(b) > 0.01);
        if (!moving.length) return;
        const gap = (a, b) => {
            const A = pre.get(a).p, B = pre.get(b).p;
            return Math.hypot(A.x - B.x, A.z - B.z) - 2 * R;
        };
        const seen = new Set();
        for (const start of moving){
            if (seen.has(start)) continue;
            // Any ball the group's fastest pace could reach within the step
            // belongs to it: a struck ball passes that pace on to the next.
            const group = [start];
            seen.add(start);
            let vmax = speed(start);
            for (let grew = true; grew;){
                grew = false;
                const reach = 2 * vmax * dt + 0.0005;
                for (const m of group){
                    for (const b of bodies){
                        if (seen.has(b) || gap(m, b) >= reach) continue;
                        seen.add(b);
                        group.push(b);
                        vmax = Math.max(vmax, speed(b));
                        grew = true;
                    }
                }
            }
            if (group.length < 3) continue;
            if (group.some(b => Math.abs(pre.get(b).p.y - R) > 0.002)) continue;

            const states = group.map(b => {
                const s = pre.get(b);
                return { p: { x: s.p.x, z: s.p.z }, v: { ...s.v }, w: { ...s.w } };
            });
            const reach = 2 * vmax * dt + 0.0005;
            const walls = this.game.table.walls;
            const cushions = [];
            states.forEach((s, i) => walls.forEach((wall, k) => {
                const dist = wall.nose(s.p).dist;
                if (dist >= R + reach) return;
                const key = `${group[i].id}:${k}`, held = pressed.get(key);
                const give = Math.max(0, R - dist - (held ? held.squeeze : 0));
                cushions.push({ i, wall, nose: outlineNear(wall, s.p, reach), key, give: give > 1e-7 ? give : 0,
                                eta: held ? held.eta : null, rub: held ? held.rub : null,
                                pushed: held ? held.pushed : false });
            }));
            // Overlap beyond what the last burst left squeezed was let in by
            // the engine (a group on a cushion, a pair placed by
            // resolvePairs): played as a spring it would fire the balls
            // apart at up to hundreds of m/s, so the burst lets it be.
            const pairKey = (i, j) => group[i].id < group[j].id ? `${group[i].id}-${group[j].id}` : `${group[j].id}-${group[i].id}`;
            const overlap = (i, j) => 2 * R - Math.hypot(states[j].p.x - states[i].p.x, states[j].p.z - states[i].p.z);
            const slack = new Map();
            for (let i = 0; i < group.length; i++){
                for (let j = i + 1; j < group.length; j++){
                    const give = overlap(i, j) - (squeezed.get(pairKey(i, j)) || 0);
                    if (give > 1e-7) slack.set(i * 64 + j, give);
                }
            }
            const began = burst(states, dt, slack, cushions);
            for (let i = 0; i < group.length; i++){
                for (let j = i + 1; j < group.length; j++){
                    const held = overlap(i, j) - (slack.get(i * 64 + j) || 0);
                    if (held > 0) this.squeezed.set(pairKey(i, j), held);
                }
            }
            for (const c of cushions){
                const squeeze = Math.max(0, R - c.wall.nose(states[c.i].p).dist - c.give);
                if (c.touching) this.pressed.set(c.key, { squeeze, eta: c.eta, rub: c.rub, pushed: c.pushed });
            }
            this.reportContacts(group, began, cushions);
            this.burstBodies = this.burstBodies || new Set();
            group.forEach((body, i) => {
                const s = states[i];
                // The integrator adds v·dt next, so start it that far back.
                body.position.x = s.p.x - s.v.x * dt;
                body.position.z = s.p.z - s.v.z * dt;
                body.velocity.x = s.v.x;
                body.velocity.z = s.v.z;
                body.angularVelocity.set(s.w.x, s.w.y, s.w.z);
                body.wakeUp();
                this.burstBodies.add(body);
            });
        }
    }

    /** Contacts that began inside a cluster burst never reach the engine's
        collide events, so pass them on here: the cue ball's first contact
        and each cushion touched, for the referee, and the click of each
        impact. */
    reportContacts(group, began, cushions){
        if (!began.length) return;
        const game = this.game;
        const ballOf = body => game.balls.find(b => b.rigidBody === body) ||
                               (game.lagBall.rigidBody === body ? game.lagBall : null);
        const cue = game.cueball;
        for (const { i, j, cushion, speed } of began){
            if (cushion !== undefined){
                const ball = ballOf(group[i]);
                if (ball) this.reportCushion(ball, cushions[cushion].wall.rail, speed);
                continue;
            }
            const a = ballOf(group[i]), b = ballOf(group[j]);
            if (!a || !b) continue;
            if (cue.firstContactId === null && (a === cue || b === cue)){
                cue.firstContactId = (a === cue ? b : a).id;
            }
            // Every ball the cue ball meets, for the snooker referee.
            if (a === cue || b === cue) cue.noteContact((a === cue ? b : a).id);
            if (game.simEvents || !game.sound) continue;
            const ka = group[i].id, kb = group[j].id;
            game.sound.collision('ball', speed, ka < kb ? `${ka}-${kb}` : `${kb}-${ka}`);
        }
    }

    /** A cushion contact made inside a burst, told the way Game.onBallCollide
        tells the engine's: the rail rule (or a shadow simulation's record of
        it) and the thud. */
    reportCushion(ball, rail, speed){
        const game = this.game;
        if (game.simEvents){
            game.simEvents.push({ event: 'rail', id: ball.id, after: game.cueball.firstContactId !== null });
            return;
        }
        if (game.gameState && game.gameState.matchManager.active){
            game.gameState.matchManager.onRailContact(ball, rail);
        }
        if (game.sound) game.sound.collision('cushion', speed);
    }
}

export { BallContacts };
