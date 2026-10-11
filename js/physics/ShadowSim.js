import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
import { RAIL_X, RAIL_Z } from './tuning.js';
import { isCloth } from './mode.js';
import { rest } from './ClothPath.js';

/**
 * Shadow simulation: play a candidate shot through the real physics, read
 * where everything finishes, then restore the table. Sound, pocketing and the
 * referee are muted meanwhile through `game.simEvents`, which collects the
 * events instead. Synchronous, ~0.1 s per run, so PositionSearch spreads runs
 * across frames.
 */

function snapshot(game){
    const cue = game.cueball;
    return {
        balls: game.balls.map(b => ({
            b,
            p: b.rigidBody.position.clone(), q: b.rigidBody.quaternion.clone(),
            v: b.rigidBody.velocity.clone(), w: b.rigidBody.angularVelocity.clone(),
            sleep: b.rigidBody.sleepState,
            fallen: b.fallen, onTable: b.onTable, visible: b.mesh.visible,
            mp: b.mesh.position.clone(), mq: b.mesh.quaternion.clone(),
        })),
        cue: {
            spin: { x: cue.spin.x, y: cue.spin.y },
            forward: cue.forward.clone(),
            shotDir: cue.shotDir.clone(),
            spinArmed: cue.spinArmed, followDrawActive: cue.followDrawActive,
            spinRatio: cue.spinRatio, fdTangent: cue.fdTangent, fdSpin: cue.fdSpin,
            fdPerp: cue.fdPerp, contactOut: cue.contactOut,
            followDrawDelay: cue.followDrawDelay, followDrawTimer: cue.followDrawTimer,
            firstContactId: cue.firstContactId,
        },
    };
}

function restore(game, snap){
    const world = game.world;
    for (const s of snap.balls){
        const b = s.b, body = b.rigidBody;
        world.removeBody(body);
        body.position.copy(s.p);
        body.quaternion.copy(s.q);
        body.velocity.copy(s.v);
        body.angularVelocity.copy(s.w);
        body.force.set(0, 0, 0);
        body.torque.set(0, 0, 0);
        body.previousPosition.copy(s.p);
        body.interpolatedPosition.copy(s.p);
        if (s.onTable) world.addBody(body);
        if (s.sleep === CANNON.Body.SLEEPING){
            body.sleep();
        } else {
            body.wakeUp();
            body.sleepState = s.sleep;
        }
        b.cushionHits.length = 0;
        b.fallen = s.fallen;
        b.onTable = s.onTable;
        b.mesh.visible = s.visible;
        b.mesh.position.copy(s.mp);
        b.mesh.quaternion.copy(s.mq);
    }
    const cue = game.cueball, c = snap.cue;
    cue.spin.x = c.spin.x; cue.spin.y = c.spin.y;
    cue.forward.copy(c.forward);
    cue.shotDir.copy(c.shotDir);
    cue.spinArmed = c.spinArmed;
    cue.followDrawActive = c.followDrawActive;
    cue.spinRatio = c.spinRatio;
    cue.fdTangent = c.fdTangent;
    cue.fdSpin = c.fdSpin;
    cue.fdPerp = c.fdPerp;
    cue.contactOut = c.contactOut;
    cue.followDrawDelay = c.followDrawDelay;
    cue.followDrawTimer = c.followDrawTimer;
    cue.firstContactId = c.firstContactId;
    game.ballHits = [];
}

/** Where a ball rolling at `v` along `dir` from `p` stops on open cloth,
    clamped to the rail lines (close enough for judging a leave). The new
    physics rolls the body's own state out, slide and cushions included. */
function rollOut(p, v, dir, body){
    if (isCloth()){
        const r = rest(p, body.velocity, body.angularVelocity);
        return { x: r.x, z: r.z };
    }
    const s = Ball.rollDistance(v);
    return { x: Math.max(-RAIL_X, Math.min(RAIL_X, p.x + dir.x * s)),
             z: Math.max(-RAIL_Z, Math.min(RAIL_Z, p.z + dir.z * s)) };
}

// Once every ball is under COARSE_BELOW, the slow roll-out (most of a shot's
// simulated time) can run at a coarser step. Contacts and the cue's
// follow/draw grip rebound differently at the coarse step, so a moving ball
// within CONTACT_MARGIN of a rail or another ball, or an active grip, keeps
// the run on the game's own step.
const COARSE_BELOW = 1.0;     // m/s
const COARSE_STEPS = 4;       // 480 Hz → 120 Hz
const CONTACT_MARGIN = 0.03;  // m, beyond a ball's own radius
const MAX_TIME = 6;           // s of simulated play
const SETTLE_SPEED = 0.2;     // m/s: slower than this counts as stopped

/** Play `shot` ({ dir, impulse, spin, elev }) from the table as it stands and
    report the outcome. Stops when every ball is under SETTLE_SPEED, on a
    scratch, or at MAX_TIME; anything still creeping is rolled out
    analytically. `coarse: false` keeps the game's own step throughout
    (slower, but exactly what the table would do). */
export function simulateShot(game, shot, opts = {}){
    const coarse = opts.coarse !== false;
    const FIXED = game.world.fixedTimeStep;
    const cue = game.cueball;
    const snap = snapshot(game);
    const events = [];
    game.simEvents = events;

    const result = { potted: [], scratch: false, firstContact: null, railAfter: false,
                     cueRest: null, objRest: new Map(), objDeparture: new Map(),
                     dropAt: new Map(), time: 0 };
    try {
        cue.setSpin(shot.spin ? shot.spin.x : 0, shot.spin ? shot.spin.y : 0);
        cue.hitDir(shot.dir, shot.impulse, shot.elev || 0);

        const balls = game.balls;
        let t = 0, slow = false, contactNear = false;
        while (t < MAX_TIME){
            const dt = coarse && slow && !contactNear && !cue.followDrawActive
                ? FIXED * COARSE_STEPS : FIXED;
            game.world.step(dt);
            for (const b of balls) if (!b.fallen) b.stepPhysics(dt);
            t += dt;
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
            contactNear = false;
            for (const b of balls){
                if (b.fallen) continue;
                const v = b.rigidBody.velocity;
                const sp = Math.hypot(v.x, v.z);
                if (sp > fastest) fastest = sp;
                if (sp > 0.02 && !contactNear){
                    const p = b.rigidBody.position;
                    if (Math.abs(p.x) > RAIL_X - CONTACT_MARGIN || Math.abs(p.z) > RAIL_Z - CONTACT_MARGIN){
                        contactNear = true;
                    } else {
                        for (const o of balls){
                            if (o === b || o.fallen) continue;
                            const q = o.rigidBody.position;
                            if (Math.hypot(q.x - p.x, q.z - p.z) < 2 * Ball.RADIUS + CONTACT_MARGIN){
                                contactNear = true;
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
            slow = fastest < COARSE_BELOW;
            if (t > 0.2 && !moving) break;
        }

        result.time = t;
        result.firstContact = cue.firstContactId;
        for (const e of events){
            if (e.event === 'balldrop' && e.id > 0) result.potted.push(e.id);
            if (e.event === 'rail' && e.after) result.railAfter = true;
        }
        const restOf = b => {
            const p = b.rigidBody.position, v = b.rigidBody.velocity;
            const sp = Math.hypot(v.x, v.z);
            if (result.scratch && b === cue) return { x: p.x, z: p.z };
            if (sp < 0.02 || p.y < Ball.RADIUS * 0.9) return { x: p.x, z: p.z };
            return rollOut(p, sp, { x: v.x / sp, z: v.z / sp }, b.rigidBody);
        };
        result.cueRest = restOf(cue);
        for (const b of balls){
            if (b.id > 0 && !b.fallen) result.objRest.set(b.id, restOf(b));
        }
    } finally {
        game.simEvents = null;
        restore(game, snap);
    }
    return result;
}
