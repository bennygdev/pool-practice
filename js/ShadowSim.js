import * as CANNON from '../../libs/cannon-es.js';
import { Ball } from './Ball.js';
import { RAIL_X, RAIL_Z } from './AimAssist.js';

/**
 * The shadow simulation: play a candidate shot through the real physics —
 * cushions, throw, english, follow and draw exactly as the table would have
 * them — read where everything finishes, then put the table back the way it
 * was. Sounds, pocket bookkeeping and the match referee are muted for the
 * duration through `game.simEvents`, which collects what they would have
 * been told instead.
 *
 * Runs synchronously and costs roughly a tenth of a second of real time per
 * candidate, so callers spread candidates across frames (PositionSearch).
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
        // Out of the world whatever state the run left it in, state written
        // back, and back in only if it was on the table to begin with.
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
}

/** Where a ball rolling at `v` along `dir` from `p` comes to rest on open
    cloth. Two brakes act on it: the constant cloth braking a = ROLL_DECEL
    and the body's exponential damping k, so dv/dt = -a - k·v and the run is
    v/k - (a/k²)·ln(1 + k·v/a). Clamped to the rail lines — a cushion in the
    way stops it there or thereabouts, which is close enough for a leave. */
function rollOut(p, v, dir, k){
    const a = Ball.ROLL_DECEL;
    const s = v / k - (a / (k * k)) * Math.log(1 + k * v / a);
    return { x: Math.max(-RAIL_X, Math.min(RAIL_X, p.x + dir.x * s)),
             z: Math.max(-RAIL_Z, Math.min(RAIL_Z, p.z + dir.z * s)) };
}

// The game steps at 480 Hz so a full-power ball can't tunnel. Once every
// ball is under COARSE_BELOW the same step scaled up COARSE_STEPS times
// still moves a ball less than a centimetre, and the slow roll-out — which
// is most of a shot's simulated life on this cloth — costs a quarter as much.
// Contacts are the exception: a cushion or ball met at the coarse step
// rebounds measurably differently, so any moving ball within CONTACT_MARGIN
// of a rail line or of another ball puts the run back on fine steps. So is
// the cue's follow/draw grip after its first contact (WhiteBall
// updateFollowDraw): it nudges the velocity every step while the cloth grips
// back, and at the coarse step the two settle differently — leaves came out
// up to ~0.45 m from where the table actually put the cue ball.
const COARSE_BELOW = 1.0;     // m/s
const COARSE_STEPS = 4;       // 480 Hz → 120 Hz
const CONTACT_MARGIN = 0.03;  // m, beyond a ball's own radius

/** Play `shot` ({ dir, impulse, spin, elev }) from the table as it stands and
    report the outcome. The run stops when every ball still up is slower than
    `settleSpeed`, when the cue ball scratches, or at `maxTime` seconds of
    simulated play; whatever is still creeping at the stop is rolled out
    analytically (rollOut), which is far cheaper than simulating the last
    slow metre and accurate on open cloth. `coarse: false` keeps the game's
    own step rate throughout (slower, bit-for-bit what the table would do). */
export function simulateShot(game, shot, opts = {}){
    const maxTime = opts.maxTime ?? 6;
    const settleSpeed = opts.settleSpeed ?? 0.2;
    const coarse = opts.coarse !== false;
    const coarseBelow = opts.coarseBelow ?? COARSE_BELOW;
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

        let t = 0, slow = false, contactNear = false, nextTrace = 0;
        while (t < maxTime){
            const dt = coarse && slow && !contactNear && !cue.followDrawActive
                ? FIXED * COARSE_STEPS : FIXED;
            game.world.step(dt);
            for (const b of game.balls) if (!b.fallen) b.stepPhysics(dt);
            t += dt;
            // Drops, the same way Ball.update catches them. Where it went down
            // says which pocket took it.
            for (const b of game.balls){
                if (!b.fallen && b.rigidBody.position.y < -Ball.RADIUS){
                    result.dropAt.set(b.id, { x: b.rigidBody.position.x, z: b.rigidBody.position.z });
                    b.onEnterHole();
                }
            }
            if (events.some(e => e.event === 'whitedrop')){ result.scratch = true; break; }

            // Optional trace for debugging a run: a row every 0.1 s.
            if (opts.trace && t >= nextTrace){
                nextTrace += 0.1;
                opts.trace.push({ t: +t.toFixed(2), balls: game.balls.filter(b => !b.fallen).map(b => ({
                    id: b.id, x: +b.rigidBody.position.x.toFixed(3), y: +b.rigidBody.position.y.toFixed(3),
                    z: +b.rigidBody.position.z.toFixed(3),
                    sp: +Math.hypot(b.rigidBody.velocity.x, b.rigidBody.velocity.z).toFixed(2) })) });
            }

            let moving = false, fastest = 0;
            contactNear = false;
            const up = game.balls.filter(b => !b.fallen);
            for (const b of up){
                const v = b.rigidBody.velocity;
                const sp = Math.hypot(v.x, v.z);
                if (sp > fastest) fastest = sp;
                if (sp > 0.02 && !contactNear){
                    const p = b.rigidBody.position;
                    if (Math.abs(p.x) > RAIL_X - CONTACT_MARGIN || Math.abs(p.z) > RAIL_Z - CONTACT_MARGIN){
                        contactNear = true;
                    } else {
                        for (const o of up){
                            if (o === b) continue;
                            const q = o.rigidBody.position;
                            if (Math.hypot(q.x - p.x, q.z - p.z) < 2 * Ball.RADIUS + CONTACT_MARGIN){
                                contactNear = true;
                                break;
                            }
                        }
                    }
                }
                // The direction each object ball first sets off in — the
                // position search reads the throw off this.
                if (b.id > 0 && sp > 0.1 && !result.objDeparture.has(b.id)){
                    result.objDeparture.set(b.id, { x: v.x / sp, z: v.z / sp });
                }
                // A ball dropping into a pocket is slow across the cloth but
                // very much still going — wait for it to actually fall.
                if (sp > settleSpeed || Math.abs(v.y) > settleSpeed ||
                    b.rigidBody.position.y < Ball.RADIUS * 0.9) moving = true;
            }
            slow = fastest < coarseBelow;
            if (t > 0.2 && !moving) break;
        }

        result.time = t;
        result.firstContact = cue.firstContactId;
        for (const e of events){
            if (e.event === 'balldrop' && e.id > 0) result.potted.push(e.id);
            if (e.event === 'rail' && e.after) result.railAfter = true;
        }
        // cannon applies damping as v *= (1 - d)^dt per step — an exponential
        // with this rate.
        const k = -Math.log(1 - cue.rigidBody.linearDamping);
        const restOf = b => {
            const p = b.rigidBody.position, v = b.rigidBody.velocity;
            const sp = Math.hypot(v.x, v.z);
            if (result.scratch && b === cue) return { x: p.x, z: p.z };
            if (sp < 0.02 || p.y < Ball.RADIUS * 0.9) return { x: p.x, z: p.z };
            return rollOut(p, sp, { x: v.x / sp, z: v.z / sp }, k);
        };
        result.cueRest = restOf(cue);
        for (const b of game.balls){
            if (b.id > 0 && !b.fallen) result.objRest.set(b.id, restOf(b));
        }
    } finally {
        game.simEvents = null;
        restore(game, snap);
    }
    return result;
}
