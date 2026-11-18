import { Ball } from './Ball.js';
import { RAIL_X, RAIL_Z } from './tuning.js';
import { rest } from './ClothPath.js';

/**
 * Shadow simulation: play a candidate shot through the real physics, read
 * where everything finishes, then restore the table. Sound, pocketing and the
 * referee are muted meanwhile through `game.simEvents`, which collects the
 * events instead. A run takes up to ~0.1 s, so ShotRun can play one a slice
 * at a time and SearchSims spreads a search's runs across frames.
 */

/** The real table, to put back exactly after a shadow simulation: all the
    physics carries from one substep to the next (pauseRun: the bodies and
    the order the engine takes them in, its clock, which times a ball's
    falling asleep, its contact records, the ball-on-ball model's state, the
    cue ball's aim and spin) and where each ball is drawn. A simulation then
    leaves no trace on a table that is still settling. */
function snapshot(game){
    return {
        run: pauseRun(game),
        meshes: game.balls.map(b => ({ b, p: b.mesh.position.clone(), q: b.mesh.quaternion.clone() })),
    };
}

function restore(game, snap){
    resumeRun(game, snap.run);
    for (const m of snap.meshes){
        m.b.mesh.position.copy(m.p);
        m.b.mesh.quaternion.copy(m.q);
    }
}

/** Where a ball at `p` stops on open cloth, rolling its body's own state out
    (slide and cushions included). */
function rollOut(p, body){
    const r = rest(p, body.velocity, body.angularVelocity);
    return { x: r.x, z: r.z };
}

// Once every ball is under COARSE_BELOW, the slow roll-out (most of a shot's
// simulated time) can run at a coarser step. Contacts rebound differently at
// the coarse step, so a moving ball within CONTACT_MARGIN of a rail or
// another ball keeps the run on the game's own step.
const COARSE_BELOW = 1.0;     // m/s
const COARSE_STEPS = 4;       // 480 Hz → 120 Hz
const CONTACT_MARGIN = 0.03;  // m, beyond a ball's own radius
const MAX_TIME = 6;           // s of simulated play
const SETTLE_SPEED = 0.2;     // m/s: slower than this counts as stopped
const STILL = 0.01;           // m/s: slower than this can't reach a pocket
// A run played to rest (`toRest`) ends only when every ball has gone to
// sleep, the way the real table ends a shot, so it leaves the balls exactly
// where the table does (the roll-out from SETTLE_SPEED ignores the other
// balls, and a creeping ball can still touch one). It may run this long.
const REST_TIME = 15;         // s of simulated play

/** Whether a slow ball may still drop, so the run must play on rather than
    roll it out on open cloth, which has no holes: it is past a cushion line
    (in a pocket's throat), or its roll-out reaches a rail line inside a
    pocket mouth. A ball creeping into a corner along the rail rubs the jaw
    and is under SETTLE_SPEED for its last few centimetres; stopping there
    would call about one Heyball pot in four a miss that the table makes. */
function mayDrop(b, mouths){
    const body = b.rigidBody, p = body.position, v = body.velocity;
    if (Math.hypot(v.x, v.z) < STILL) return false;
    if (Math.abs(p.x) > RAIL_X || Math.abs(p.z) > RAIL_Z) return true;
    return rest(p, v, body.angularVelocity, mouths).pocketed;
}

/** Play `shot` ({ dir, impulse, spin, elev }) from the table as it stands and
    report the outcome. Stops when every ball is under SETTLE_SPEED and none
    may still drop (mayDrop), on a scratch, or at MAX_TIME; anything still
    creeping is rolled out analytically. `coarse: false` keeps the game's own
    step throughout (slower, but exactly what the table would do), and
    `toRest: true` (with it) plays on until every ball is asleep. */
export function simulateShot(game, shot, opts = {}){
    const run = new ShotRun(game, shot, opts);
    run.advance();
    return run.result;
}

/**
 * simulateShot a slice at a time, for a run too long for one frame (the
 * snooker break-off, played at the game's own step). advance(budget) plays
 * on for about `budget` ms and puts the real table back; the next call
 * carries on exactly where it stopped: everything the physics carries from
 * one substep to the next is kept between slices (the bodies, their order
 * and contact records in the world, the world's clock, the ball-on-ball
 * contact model's state). The result is the one simulateShot gives. Should
 * the real table change between slices, the run starts again from it.
 */
export class ShotRun {
    constructor(game, shot, opts = {}){
        this.game = game;
        this.shot = shot;
        this.coarse = opts.coarse !== false;
        this.toRest = !!opts.toRest;
        this.done = false;
        this.result = null;
        this.start = null;     // the real table the run started from
        this.paused = null;    // the run's own state between slices
    }

    /** Play on for up to `budget` ms (all of it by default). True once the
        run is over and `result` is in. */
    advance(budget = Infinity){
        if (this.done) return true;
        const game = this.game;
        const until = budget === Infinity ? Infinity : performance.now() + budget;
        // The real table as this slice finds it, put back after it.
        const real = snapshot(game);
        if (this.paused && !sameTable(this.start, real)) this.paused = null;
        let finished = false;
        if (!this.paused){
            this.start = real;
            this.events = [];
            game.simEvents = this.events;
            this.result = { potted: [], scratch: false, firstContact: null, railAfter: false,
                            cueRest: null, objRest: new Map(), objDeparture: new Map(),
                            dropAt: new Map(), time: 0 };
            this.loop = { t: 0, slow: false, contactNear: false };
        } else {
            game.simEvents = this.events;
        }
        try {
            if (!this.paused){
                const cue = game.cueball, shot = this.shot;
                cue.setSpin(shot.spin ? shot.spin.x : 0, shot.spin ? shot.spin.y : 0);
                cue.hitDir(shot.dir, shot.impulse, shot.elev || 0);
            } else {
                resumeRun(game, this.paused);
                this.paused = null;
            }
            finished = this.play(until);
            if (finished) this.collect();
            else this.paused = pauseRun(game);
        } finally {
            game.simEvents = null;
            restore(game, real);
            if (finished || !this.paused) this.done = true;
        }
        return this.done;
    }

    /** The substeps, until the balls settle (true) or the time is up. */
    play(until){
        const game = this.game, result = this.result, L = this.loop;
        const FIXED = game.world.fixedTimeStep;
        const cue = game.cueball;
        const balls = game.balls;
        const limit = this.toRest ? REST_TIME : MAX_TIME;
        while (L.t < limit){
            const dt = this.coarse && L.slow && !L.contactNear ? FIXED * COARSE_STEPS : FIXED;
            game.world.step(dt);
            for (const b of balls) if (!b.fallen) b.stepPhysics(dt);
            L.t += dt;
            // Drops, caught as in Ball.update; where it fell says which pocket.
            for (const b of balls){
                if (!b.fallen && b.rigidBody.position.y < -Ball.RADIUS){
                    result.dropAt.set(b.id, { x: b.rigidBody.position.x, z: b.rigidBody.position.z });
                    b.onEnterHole();
                    if (b === cue) result.scratch = true;
                }
            }
            if (result.scratch) break;

            let moving = false, fastest = 0;
            L.contactNear = false;
            for (const b of balls){
                if (b.fallen) continue;
                const v = b.rigidBody.velocity;
                const sp = Math.hypot(v.x, v.z);
                if (sp > fastest) fastest = sp;
                if (sp > 0.02 && !L.contactNear){
                    const p = b.rigidBody.position;
                    if (Math.abs(p.x) > RAIL_X - CONTACT_MARGIN || Math.abs(p.z) > RAIL_Z - CONTACT_MARGIN){
                        L.contactNear = true;
                    } else {
                        for (const o of balls){
                            if (o === b || o.fallen) continue;
                            const q = o.rigidBody.position;
                            if (Math.hypot(q.x - p.x, q.z - p.z) < 2 * Ball.RADIUS + CONTACT_MARGIN){
                                L.contactNear = true;
                                break;
                            }
                        }
                    }
                }
                // Each object ball's first direction, for the search's throw correction.
                if (b.id > 0 && sp > 0.1 && !result.objDeparture.has(b.id)){
                    result.objDeparture.set(b.id, { x: v.x / sp, z: v.z / sp });
                }
                // A ball dropping into a pocket is slow across the cloth but
                // still going; wait for it to fall.
                if (sp > SETTLE_SPEED || Math.abs(v.y) > SETTLE_SPEED ||
                    b.rigidBody.position.y < Ball.RADIUS * 0.9) moving = true;
            }
            L.slow = fastest < COARSE_BELOW;
            if (this.toRest){
                if (L.t > 0.2 && balls.every(b => b.fallen || !b.onTable || b.isSleeping)) break;
            } else if (L.t > 0.2 && !moving){
                const mouths = game.table.layout.mouths;
                if (!balls.some(b => !b.fallen && mayDrop(b, mouths))) break;
            }
            // Out of time: pause here, after at least one substep.
            if (until !== Infinity && performance.now() > until) return false;
        }
        return true;
    }

    /** The outcome, read off the table where the run left it. */
    collect(){
        const game = this.game, result = this.result, cue = game.cueball;
        result.time = this.loop.t;
        result.firstContact = cue.firstContactId;
        for (const e of this.events){
            if (e.event === 'balldrop' && e.id > 0) result.potted.push(e.id);
            if (e.event === 'rail' && e.after) result.railAfter = true;
        }
        const restOf = b => {
            const p = b.rigidBody.position, v = b.rigidBody.velocity;
            const sp = Math.hypot(v.x, v.z);
            if (result.scratch && b === cue) return { x: p.x, z: p.z };
            if (sp < 0.02 || p.y < Ball.RADIUS * 0.9) return { x: p.x, z: p.z };
            return rollOut(p, b.rigidBody);
        };
        result.cueRest = restOf(cue);
        for (const b of game.balls){
            if (b.id > 0 && !b.fallen) result.objRest.set(b.id, restOf(b));
        }
    }
}

// How long one step() of a search plays its simulations (ms): most of a
// frame at 60 frames a second, so the game keeps drawing at full rate while
// the AI, the coach or the A key thinks.
export const SEARCH_STEP_MS = 12;

/**
 * The simulations of a search that works one step() a frame (PositionSearch,
 * EscapeSearch). Each step plays for about SEARCH_STEP_MS: the simulation in
 * hand carries on (a ShotRun, paused part-way when the time is up, so a long
 * shot never holds a frame up), and while time is left the search starts its
 * next piece of work. Every simulation's result is the one simulateShot
 * gives, and they come in the same order; only how they spread over the
 * frames changes.
 */
export class SearchSims {
    constructor(game){
        this.game = game;
        this.run = null;    // the simulation in hand
        this.then = null;   // what to do with its result
    }

    /** Simulate `shot` (as simulateShot takes it, with its `opts`), then hand
        the result to `then`. */
    play(shot, opts, then){
        this.run = new ShotRun(this.game, shot, opts);
        this.then = then;
    }

    /** One step of a search whose next piece of work is `next()`, which
        returns false once the search is over, for about `ms`. True while
        there is more. */
    step(next, ms = SEARCH_STEP_MS){
        const until = performance.now() + ms;
        for (;;){
            if (this.run){
                if (!this.run.advance(Math.max(1, until - performance.now()))) return true;
                const { run, then } = this;
                this.run = this.then = null;
                then(run.result);
            } else if (!next()) return false;
            if (performance.now() >= until) return true;
        }
    }
}

/** Do two snapshots of the real table have the balls in the same places,
    with the same motion, and the same ones in play? */
function sameTable(a, b){
    return a.run.balls.every((s, i) => {
        const t = b.run.balls[i];
        return s.b === t.b && s.onTable === t.onTable && s.fallen === t.fallen
            && s.body.sleepState === t.body.sleepState
            && s.body.position.almostEquals(t.body.position, 0) && s.body.velocity.almostEquals(t.body.velocity, 0)
            && s.body.angularVelocity.almostEquals(t.body.angularVelocity, 0);
    });
}

const copyBody = (from, to) => {
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    to.velocity.copy(from.velocity);
    to.angularVelocity.copy(from.angularVelocity);
    to.force.copy(from.force);
    to.torque.copy(from.torque);
    to.previousPosition.copy(from.previousPosition);
    to.previousQuaternion.copy(from.previousQuaternion);
    to.interpolatedPosition.copy(from.interpolatedPosition);
    to.interpolatedQuaternion.copy(from.interpolatedQuaternion);
    to.sleepState = from.sleepState;
    to.timeLastSleepy = from.timeLastSleepy;
    to.wakeUpAfterNarrowphase = from.wakeUpAfterNarrowphase;
};
const bodyState = body => {
    const s = {};
    for (const k of ['position', 'quaternion', 'velocity', 'angularVelocity', 'force', 'torque', 'previousPosition',
                     'previousQuaternion', 'interpolatedPosition', 'interpolatedQuaternion']) s[k] = body[k].clone();
    s.sleepState = body.sleepState;
    s.timeLastSleepy = body.timeLastSleepy;
    s.wakeUpAfterNarrowphase = body.wakeUpAfterNarrowphase;
    return s;
};
const keeperState = k => ({ current: k.current.slice(), previous: k.previous.slice() });

/** Everything the physics carries from one substep to the next, between
    two slices of a ShotRun. */
function pauseRun(game){
    const world = game.world, cue = game.cueball, c = game.contacts;
    return {
        bodies: world.bodies.slice(),
        time: world.time, stepnumber: world.stepnumber, active: world.hasActiveBodies,
        matrix: world.collisionMatrix.matrix.slice(), previous: world.collisionMatrixPrevious.matrix.slice(),
        bodyKeeper: keeperState(world.bodyOverlapKeeper), shapeKeeper: keeperState(world.shapeOverlapKeeper),
        balls: game.balls.map(b => ({
            b, body: bodyState(b.rigidBody), fallen: b.fallen, onTable: b.onTable,
            visible: b.mesh.visible, hits: b.cushionHits.slice(),
        })),
        cue: { spin: { ...cue.spin }, forward: cue.forward.clone(), shotDir: cue.shotDir.clone(),
               firstContactId: cue.firstContactId },
        contacts: { hits: c.hits.slice(), preSolve: c.preSolve, burstBodies: c.burstBodies,
                    squeezed: c.squeezed, pressed: c.pressed },
    };
}

/** Put a ShotRun's paused state (pauseRun) back into the world. */
function resumeRun(game, s){
    const world = game.world, cue = game.cueball, c = game.contacts;
    for (const b of world.bodies) b.world = null;
    world.bodies.length = 0;
    world.idToBodyMap = {};
    s.bodies.forEach((body, i) => {
        world.bodies.push(body);
        body.index = i;
        body.world = world;
        world.idToBodyMap[body.id] = body;
    });
    world.time = s.time;
    world.stepnumber = s.stepnumber;
    world.hasActiveBodies = s.active;
    world.collisionMatrix.matrix = s.matrix.slice();
    world.collisionMatrixPrevious.matrix = s.previous.slice();
    for (const [k, v] of [[world.bodyOverlapKeeper, s.bodyKeeper], [world.shapeOverlapKeeper, s.shapeKeeper]]){
        k.current = v.current.slice();
        k.previous = v.previous.slice();
    }
    for (const q of s.balls){
        copyBody(q.body, q.b.rigidBody);
        q.b.fallen = q.fallen;
        q.b.onTable = q.onTable;
        q.b.mesh.visible = q.visible;
        q.b.cushionHits = q.hits.slice();
    }
    cue.spin.x = s.cue.spin.x; cue.spin.y = s.cue.spin.y;
    cue.forward.copy(s.cue.forward);
    cue.shotDir.copy(s.cue.shotDir);
    cue.firstContactId = s.cue.firstContactId;
    c.hits = s.contacts.hits.slice();
    c.preSolve = s.contacts.preSolve;
    c.burstBodies = s.contacts.burstBodies;
    c.squeezed = s.contacts.squeezed;
    c.pressed = s.contacts.pressed;
}

/** Run `fn` with every ball's mesh where simulateShot result `r` left it and
    the potted ones marked fallen, then put the meshes back. The aim assist
    reads mesh positions, so this is how it sees the leave. */
export function withResult(game, r, fn){
    const saved = game.balls.map(b => ({ b, p: b.mesh.position.clone(), fallen: b.fallen }));
    for (const b of game.balls){
        if (b.id === 0){ b.mesh.position.set(r.cueRest.x, Ball.RADIUS, r.cueRest.z); continue; }
        if (r.potted.includes(b.id)){ b.fallen = true; continue; }
        const o = r.objRest.get(b.id);
        if (o) b.mesh.position.set(o.x, Ball.RADIUS, o.z);
    }
    try { return fn(); }
    finally { for (const s of saved){ s.b.mesh.position.copy(s.p); s.b.fallen = s.fallen; } }
}
