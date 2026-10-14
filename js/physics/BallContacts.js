import { Ball } from './Ball.js';
import { RAIL_X, RAIL_Z } from './tuning.js';
import { ballCollision } from './Cloth.js';
import { burst } from './Cluster.js';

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
                body.position.set(p.x + v.x * (tau + dt), p.y, p.z + v.z * (tau + dt));
                body.velocity.set(v.x, 0, v.z);
                body.angularVelocity.set(w.x, w.y, w.z);
                body.wakeUp();
            }
        }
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
        rather than from an overlap the engine already let happen. A group
        touching a cushion or off the bed keeps the engine's answer; two balls
        on their own are resolvePairs'. */
    resolveClusters(){
        this.burstBodies = null;
        const pre = this.preSolve;
        this.preSolve = null;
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
            const off = group.some(b => {
                const s = pre.get(b);
                return Math.abs(s.p.y - R) > 0.002 ||
                       Math.abs(s.p.x) > RAIL_X - 0.002 || Math.abs(s.p.z) > RAIL_Z - 0.002;
            });
            if (off) continue;

            const states = group.map(b => {
                const s = pre.get(b);
                return { p: { x: s.p.x, z: s.p.z }, v: { ...s.v }, w: { ...s.w } };
            });
            const began = burst(states, dt);
            this.reportContacts(group, began);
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

    /** Ball contacts that began inside a cluster burst never reach the
        engine's collide events, so pass them on here: the cue ball's first
        contact for the referee, and the click of each impact. */
    reportContacts(group, began){
        if (!began.length) return;
        const game = this.game;
        const ballOf = body => game.balls.find(b => b.rigidBody === body) ||
                               (game.lagBall.rigidBody === body ? game.lagBall : null);
        const cue = game.cueball;
        for (const { i, j, speed } of began){
            const a = ballOf(group[i]), b = ballOf(group[j]);
            if (!a || !b) continue;
            if (cue.firstContactId === null && (a === cue || b === cue)){
                cue.firstContactId = (a === cue ? b : a).id;
            }
            if (game.simEvents || !game.sound) continue;
            const ka = group[i].id, kb = group[j].id;
            game.sound.collision('ball', speed, ka < kb ? `${ka}-${kb}` : `${kb}-${ka}`);
        }
    }
}

export { BallContacts };
