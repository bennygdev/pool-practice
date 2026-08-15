import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { MAX_IMPULSE } from './StrengthBar.js';

const D = Ball.RADIUS * 2; // ball diameter

// Pace model shared by the aim (throw compensation needs the expected contact
// speed) and the recommended power: A = v² eaten per metre of pot-pace roll,
// the object ball keeps ~5/7 through its slide, the strike settles to ~0.6 of
// launch speed. POT_MARGIN is how much roll past the pocket to allow for.
const A = 0.65;
const POT_MARGIN = 0.4;
const SLIDE_KEEP = 0.69;
const SETTLE = 0.6;
// Speed a ball keeps off a cushion (straight-in, measured in-engine). A bank's
// second leg is played on the ~65% that survives the rail, so its pace budget
// must inflate that leg by 1/RAIL_KEEP² — without this banks die at the rail.
const RAIL_KEEP = 0.65;

/** Cue speed at object-ball contact for a pot: enough that the object ball
    reaches the pocket dOb away with margin, through a cut of cosine `cut`. */
function contactSpeed(dOb, cut){
    const vOb = Math.sqrt(A * (dOb + POT_MARGIN));
    return vOb / (SLIDE_KEEP * Math.max(0.2, cut));
}

// Ball-centre "hug" lines when resting against a cushion (measured in-engine).
const RAIL_Z = 0.6572;  // long rails at z = ±RAIL_Z
const RAIL_X = 1.2889;  // short rails at x = ±RAIL_X
const RAIL_STANDOFF = 0.055; // how far off the rail a ball still counts as a rail ball

// Ball-centre contact lines when pressed flat against the walls (measured
// in-engine with a sustained push) — the true placement bounds. The short
// walls sit further out than RAIL_X, which is the rail-shot hug line.
const WALL_X = 1.3405;
const WALL_Z = 0.6572;

/**
 * Finds the best pottable shot from the current position using ghost-ball
 * geometry: to pot a ball into a pocket, the cue ball must arrive at the
 * "ghost" position directly behind the object ball on the ball-pocket line.
 * Tries every ball x pocket combination for a clear direct shot, and falls
 * back to one-cushion bank shots if nothing direct is available.
 */
class AimAssist {
    constructor(game){
        this.game = game;

        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);

        const cx = Table.LENGTH / 2 + 0.015;
        const cz = Table.WIDTH / 2 + 0.015;
        const mz = Table.WIDTH / 2 + 0.048;
        const diag = Math.SQRT1_2;

        // dir = unit vector pointing from the table into the pocket mouth.
        // A shot is only makeable if the object ball approaches roughly
        // along dir; how roughly depends on the mode's pocket size.
        this.pockets = [
            { name: 'corner pocket', x: -cx, z: -cz, corner: true, dir: { x: -diag, z: -diag } },
            { name: 'corner pocket', x:  cx, z: -cz, corner: true, dir: { x:  diag, z: -diag } },
            { name: 'corner pocket', x: -cx, z:  cz, corner: true, dir: { x: -diag, z:  diag } },
            { name: 'corner pocket', x:  cx, z:  cz, corner: true, dir: { x:  diag, z:  diag } },
            { name: 'side pocket',   x: 0,   z: -mz, corner: false, dir: { x: 0, z: -1 } },
            { name: 'side pocket',   x: 0,   z:  mz, corner: false, dir: { x: 0, z:  1 } },
        ];

        this.setMode(game.mode || 'snooker');

        // Lines (in ball-center coordinates) where a ball reflects off a cushion
        this.cushions = [
            { axis: 'z', v:   Table.WIDTH / 2  - 0.05 - Ball.RADIUS },
            { axis: 'z', v: -(Table.WIDTH / 2  - 0.05 - Ball.RADIUS) },
            { axis: 'x', v:   Table.LENGTH / 2 - 0.08 - Ball.RADIUS },
            { axis: 'x', v: -(Table.LENGTH / 2 - 0.08 - Ball.RADIUS) },
        ];
    }

    /** Set the acceptable approach-angle window for each pocket type.
        Snooker jaws are tight; billiards pockets take much wider approaches. */
    setMode(mode){
        const deg = a => Math.cos(a * Math.PI / 180);
        // Windows verified against the in-engine acceptance maps: beyond these
        // approach offsets the accepting band narrows to jaw-rattle territory.
        const limits = mode === 'billiards'
            ? { corner: deg(42), side: deg(35) }
            : { corner: deg(35), side: deg(30) };

        for (const pocket of this.pockets){
            pocket.minApproach = pocket.corner ? limits.corner : limits.side;
        }
    }

    /** True if a ball of diameter D swept from `from` along `dir` (unit 2D)
        hits any ball (other than those in `exclude`) before travelling maxT.
        A small margin is added: paths that merely graze another ball still
        get deflected enough to miss a pot, so treat them as blocked. */
    sweepBlocked(from, dir, maxT, exclude){
        const reach = D + 0.012;
        for (const ball of this.game.balls){
            if (ball.fallen || exclude.includes(ball)) continue;
            const wx = ball.mesh.position.x - from.x;
            const wz = ball.mesh.position.z - from.z;
            const proj = wx * dir.x + wz * dir.z;
            if (proj <= 0) continue;
            const perpSq = wx * wx + wz * wz - proj * proj;
            if (perpSq >= reach * reach) continue;
            const t = proj - Math.sqrt(reach * reach - perpSq);
            if (t < maxT - 1e-4) return true;
        }
        return false;
    }

    /** Effective aim point inside a pocket for an approach from C. Aiming at
        the hole centre only works dead on the pocket line — the jaw wedges
        block it for off-line approaches. Mapped in-engine: the accepting band
        shifts ~1.35 mm/degree of approach offset for corners, ~1 mm/degree
        (saturating at ±15 mm) for middles, in both table modes. */
    pocketTarget(pocket, C){
        let px = pocket.x, pz = pocket.z;
        for (let i = 0; i < 2; i++){ // second pass stabilises short legs
            let dx = px - C.x, dz = pz - C.z;
            const len = Math.hypot(dx, dz) || 1;
            dx /= len; dz /= len;
            const alphaDeg = Math.atan2(
                pocket.dir.x * dz - pocket.dir.z * dx,
                pocket.dir.x * dx + pocket.dir.z * dz
            ) * 180 / Math.PI;
            const off = (pocket.corner
                ? 1.35 * alphaDeg
                : Math.max(-15, Math.min(15, alphaDeg))) / 1000;
            px = pocket.x - dz * off;
            pz = pocket.z + dx * off;
        }
        return { x: px, z: pz };
    }

    evaluateDirect(ball, pocket, cue){
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const P = this.pocketTarget(pocket, C);

        let ux = P.x - C.x, uz = P.z - C.z;
        const distCP = Math.hypot(ux, uz);
        if (distCP < 1e-6) return null;
        ux /= distCP; uz /= distCP;

        // The ball must enter the pocket mouth, not skim along the jaws
        const approach = ux * pocket.dir.x + uz * pocket.dir.z;
        if (approach < pocket.minApproach) return null;

        // A near-rail ball heading along its rail into the corner belongs to
        // evaluateRailShot, which knows the cushion-squeeze limits; the plain
        // ghost line here would scrape the cushion and kick out.
        if (pocket.corner){
            if (Math.abs(C.z - Math.sign(C.z) * RAIL_Z) < RAIL_STANDOFF &&
                Math.sign(pocket.z) === Math.sign(C.z) && Math.abs(uz) < 0.34) return null;
            if (Math.abs(C.x - Math.sign(C.x) * RAIL_X) < RAIL_STANDOFF &&
                Math.sign(pocket.x) === Math.sign(C.x) && Math.abs(ux) < 0.34) return null;
        }

        // Ghost/cut/clearance math, including collision-throw compensation
        const res = this.evaluateDirectLike(ball, { x: ux, z: uz }, cue, distCP);
        if (!res) return null;

        // Object ball path must be clear too
        if (this.sweepBlocked(C, { x: ux, z: uz }, distCP - 0.02, [cue, ball])) return null;

        return {
            ball, pocket,
            bank: false,
            aimDir: res.aimDir,
            cut: res.cut,
            travel: res.distQG + distCP,
            score: approach * res.cut * res.cut / (1 + res.distQG + distCP),
            cuePath: [res.Q, res.G],
            objectPath: [C, P],
        };
    }

    /** Extra away-from-rail deflection when striking a ball pressed against a
        cushion, by cut angle (degrees). Measured in-engine on hugging balls. */
    static railSqueezeDeg(cutDeg){
        const T = [[15, 0], [28, 6.2], [44, 6.9], [60, 7.4], [75, 14]];
        if (cutDeg <= T[0][0]) return 0;
        for (let i = 1; i < T.length; i++){
            if (cutDeg <= T[i][0]){
                const f = (cutDeg - T[i - 1][0]) / (T[i][0] - T[i - 1][0]);
                return T[i - 1][1] + f * (T[i][1] - T[i - 1][1]);
            }
        }
        return T[T.length - 1][1];
    }

    /** Pot for a ball sitting on/near a cushion, rolled ALONG the rail into
        the adjacent corner pocket. Mapped in-engine: these drop when aimed
        (near-)parallel to the rail — converging on the hug line at the jaw —
        while aiming at the hole centre kicks them off the cushion. The rail
        forgives thin contact, so the steep-cut limit doesn't apply. */
    evaluateRailShot(ball, pocket, cue){
        if (!pocket.corner) return null;
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const sx = Math.sign(pocket.x), sz = Math.sign(pocket.z);

        // The two rails meeting at this corner. The target sits at the jaw on
        // the hug line, pulled ~12 mm off the cushion: an error away from the
        // rail still finds the jaw, but any push INTO the cushion kicks out.
        const OFF = 0.012;
        const candidates = [];
        // long rail (z = ±RAIL_Z), running along x
        const longStand = Math.abs(C.z - sz * RAIL_Z);
        if (longStand < RAIL_STANDOFF && (pocket.x - C.x) * sx > 0.12){
            // A hug-line run must not cross the middle pocket mouth
            const nearX = Math.min(Math.abs(C.x), Math.abs(pocket.x));
            if (!(C.x * pocket.x < 0 || nearX < 0.12)){
                candidates.push({ x: pocket.x - sx * 0.05, z: sz * (RAIL_Z - OFF),
                                  into: { x: 0, z: sz }, stand: longStand });
            }
        }
        // short rail (x = ±RAIL_X), running along z
        const shortStand = Math.abs(C.x - sx * RAIL_X);
        if (shortStand < RAIL_STANDOFF && (pocket.z - C.z) * sz > 0.12){
            // The short-wall jaw wedge is bigger, so it tolerates less error
            candidates.push({ x: sx * (RAIL_X - OFF), z: pocket.z - sz * 0.05,
                              into: { x: sx, z: 0 }, stand: shortStand, tol: 0.03 });
        }

        let best = null;
        for (const T of candidates){
            let ux = T.x - C.x, uz = T.z - C.z;
            const dOb = Math.hypot(ux, uz);
            if (dOb < 1e-6) continue;
            ux /= dOb; uz /= dOb;

            // Rail squeeze: a ball hit while pressed against the cushion
            // deflects AWAY from the rail beyond normal throw (measured ~6-7°
            // for mid cuts, ~14° very thin, fading with stand-off). Aiming
            // deeper into the cushion only amplifies the kick, so it can't be
            // compensated — it bounds which rail shots are makeable at all:
            // shallow cuts from anywhere, steeper ones only close to the jaw.
            const gx0 = C.x - ux * D, gz0 = C.z - uz * D;
            let a0x = gx0 - cue.mesh.position.x, a0z = gz0 - cue.mesh.position.z;
            const a0len = Math.hypot(a0x, a0z) || 1;
            a0x /= a0len; a0z /= a0len;
            const cut0 = Math.acos(Math.max(-1, Math.min(1, a0x * ux + a0z * uz))) * 180 / Math.PI;
            const squeeze = AimAssist.railSqueezeDeg(cut0) * Math.max(0, 1 - T.stand / RAIL_STANDOFF);
            const lateralMiss = Math.tan(squeeze * Math.PI / 180) * dOb;
            if (lateralMiss > (T.tol || 0.045)) continue;

            // Thinner than ~75° can't carry enough pace even at full power
            const res = this.evaluateDirectLike(ball, { x: ux, z: uz }, cue, dOb, 0.25);
            if (!res) continue;
            if (this.sweepBlocked(C, { x: ux, z: uz }, dOb - 0.02, [cue, ball])) continue;

            const shot = {
                ball, pocket,
                bank: false, rail: true,
                aimDir: res.aimDir,
                cut: res.cut,
                travel: res.distQG + dOb,
                // Below a clean open pot of the same shape, above a bank
                score: 0.5 * res.cut * res.cut / (1 + res.distQG + dOb),
                cuePath: [res.Q, res.G],
                objectPath: [C, { x: pocket.x, z: pocket.z }],
            };
            if (!best || shot.score > best.score) best = shot;
        }
        return best;
    }

    evaluateBank(ball, pocket, cushion, cue){
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const P = { x: pocket.x, z: pocket.z };

        // Mirror the pocket across the cushion line and aim at the reflection
        const M = { x: P.x, z: P.z };
        if (cushion.axis === 'z') M.z = 2 * cushion.v - P.z;
        else M.x = 2 * cushion.v - P.x;

        let ux = M.x - C.x, uz = M.z - C.z;
        const distCM = Math.hypot(ux, uz);
        if (distCM < 1e-6) return null;
        ux /= distCM; uz /= distCM;

        // Where does the object ball meet the cushion?
        let tC;
        if (cushion.axis === 'z'){
            if (Math.abs(uz) < 1e-6) return null;
            tC = (cushion.v - C.z) / uz;
        } else {
            if (Math.abs(ux) < 1e-6) return null;
            tC = (cushion.v - C.x) / ux;
        }
        if (tC <= 0.02 || tC >= distCM) return null;

        const H = { x: C.x + ux * tC, z: C.z + uz * tC };
        // Cushion contact must be on the table, not inside a pocket mouth
        if (cushion.axis === 'z' && Math.abs(H.x) > Table.LENGTH / 2 - 0.1) return null;
        if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) return null;

        let vx = P.x - H.x, vz = P.z - H.z;
        const distHP = Math.hypot(vx, vz);

        // Pace budget: the cushion keeps only RAIL_KEEP of the speed, so the
        // post-rail leg (and the arrival margin, spent there too) cost
        // 1/RAIL_KEEP² of their distance in pre-rail terms.
        const paceRun = tC + (distHP + POT_MARGIN) / (RAIL_KEEP * RAIL_KEEP) - POT_MARGIN;

        const result = this.evaluateDirectLike(ball, { x: ux, z: uz }, cue, paceRun);
        if (!result) return null;

        // Both legs of the object ball's journey must be clear
        if (this.sweepBlocked(C, { x: ux, z: uz }, tC, [cue, ball])) return null;
        vx /= distHP; vz /= distHP;
        if (this.sweepBlocked(H, { x: vx, z: vz }, distHP - 0.02, [cue, ball])) return null;

        // Final leg must still enter the pocket mouth cleanly
        const approach = vx * pocket.dir.x + vz * pocket.dir.z;
        if (approach < pocket.minApproach) return null;

        return {
            ball, pocket,
            bank: true,
            aimDir: result.aimDir,
            cut: result.cut,
            travel: result.distQG + tC + distHP,
            paceRun,
            score: 0.2 * approach * result.cut * result.cut / (1 + result.distQG + tC + distHP),
            cuePath: [result.Q, result.G],
            objectPath: [C, H, P],
        };
    }

    /** Shared ghost/cut/clearance math for a desired object-ball direction.
        Compensates for collision throw: the engine deflects the object ball
        a little toward the cut side (a lot, at slow contact speeds), so the
        ghost target is rotated the other way and the thrown departure lands
        on the intended line. dOb is the object ball's run to its target,
        used to estimate the contact speed the pot will be played at.
        minCut relaxes the cut limit for rail shots, where the cushion
        forgives the thin-contact error that dooms steep open-table cuts. */
    evaluateDirectLike(ball, u, cue, dOb = 1, minCut = 0.45){
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };

        // First pass with the pure ghost line to find the cut angle and side
        let G = { x: C.x - u.x * D, z: C.z - u.z * D };
        let ax = G.x - Q.x, az = G.z - Q.z;
        let distQG = Math.hypot(ax, az);
        if (distQG < 1e-3) return null;
        ax /= distQG; az /= distQG;

        let cut = ax * u.x + az * u.z;
        // Steeper than ~63°: in-engine these rattle or miss more often than
        // they drop (throw grows fast and thin contact amplifies any error),
        // so don't recommend them — except along a rail (see minCut).
        if (cut < minCut) return null;

        const side = -Math.sign(ax * u.z - az * u.x) || 0;
        const cutDeg = Math.acos(Math.min(1, cut)) * 180 / Math.PI;
        const vContact = contactSpeed(dOb, cut);
        const phi = -side * Ball.throwDeg(cutDeg, vContact) * Math.PI / 180;
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const tx = u.x * cp - u.z * sp;
        const tz = u.x * sp + u.z * cp;

        // Second pass with the compensated departure direction
        G = { x: C.x - tx * D, z: C.z - tz * D };
        // The cue ball must be able to occupy the ghost position — reject
        // contact points that sit inside a cushion.
        if (Math.abs(G.x) > RAIL_X + 0.002 || Math.abs(G.z) > RAIL_Z + 0.002) return null;
        ax = G.x - Q.x; az = G.z - Q.z;
        distQG = Math.hypot(ax, az);
        if (distQG < 1e-3) return null;
        ax /= distQG; az /= distQG;

        cut = ax * u.x + az * u.z;
        if (cut < minCut) return null;
        if (this.sweepBlocked(Q, { x: ax, z: az }, distQG, [cue, ball])) return null;

        return { aimDir: { x: ax, z: az }, cut, distQG, Q, G };
    }

    /** Where the current aim line would actually send `ball`. The cue ball
        comes to rest against it with its centre one diameter away at I, so the
        object ball leaves along C - I. An aim line that misses the ball
        altogether falls out as a pure graze (back = 0, departure square to the
        line), which is the right read for "you're cutting way too thin that
        side" — a rough sighting still says which way you meant to send it. */
    departureFor(ball, cue, dir){
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };

        const wx = C.x - Q.x, wz = C.z - Q.z;
        const proj = wx * dir.x + wz * dir.z;
        if (proj <= 0) return null; // aimed away from the ball entirely

        const perp = wx * dir.z - wz * dir.x;
        const back = Math.sqrt(Math.max(0, D * D - perp * perp));
        const t = proj - back;

        const ox = C.x - (Q.x + dir.x * t), oz = C.z - (Q.z + dir.z * t);
        const len = Math.hypot(ox, oz);
        if (len < 1e-6) return null;
        return { x: ox / len, z: oz / len };
    }

    /** The pot the player is LINING UP on `ball`, which is not always the best
        one available: score every makeable pot by how closely the object ball's
        line to that pocket matches where the current aim would actually send
        it, and take the closest. Sighting the bottom-left corner should mark
        the bottom-left corner's contact point, even when the scorer would
        rather you played the other end of the table.

        Banks are left out on purpose — with no line drawn, a contact point for
        a ball that has to go off a cushion first is unreadable. */
    findIntended(ball, aimDir){
        const cue = this.game.cueball;
        if (!ball || ball === cue || ball.fallen) return null;

        const depart = this.departureFor(ball, cue, aimDir);
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };

        let best = null, bestScore = -Infinity;
        for (const pocket of this.pockets){
            for (const shot of [this.evaluateDirect(ball, pocket, cue),
                                this.evaluateRailShot(ball, pocket, cue)]){
                if (!shot) continue;
                // Cosine between the pot's object-ball line and the departure
                // the current aim would produce. With no usable aim to read,
                // fall back to the shot's own quality.
                let score = shot.score;
                if (depart){
                    const T = shot.objectPath[1];
                    const vx = T.x - C.x, vz = T.z - C.z;
                    const len = Math.hypot(vx, vz) || 1;
                    score = (vx * depart.x + vz * depart.z) / len;
                }
                if (score > bestScore){ bestScore = score; best = shot; }
            }
        }
        return best;
    }

    /** Best shot among `balls`, fully worked out (aim, cut, power) but not
        drawn — the match AI picks its shots through this. */
    findBest(balls){
        const cue = this.game.cueball;

        let best = null;
        for (const ball of balls){
            if (ball === cue || ball.fallen) continue;
            for (const pocket of this.pockets){
                const c = this.evaluateDirect(ball, pocket, cue);
                if (c && (!best || c.score > best.score)) best = c;
                const r = this.evaluateRailShot(ball, pocket, cue);
                if (r && (!best || r.score > best.score)) best = r;
            }
        }

        if (!best){
            for (const ball of balls){
                if (ball === cue || ball.fallen) continue;
                for (const pocket of this.pockets){
                    for (const cushion of this.cushions){
                        const c = this.evaluateBank(ball, pocket, cushion, cue);
                        if (c && (!best || c.score > best.score)) best = c;
                    }
                }
            }
        }

        if (!best) return null;

        best.cutDeg = Math.round(Math.acos(Math.min(1, best.cut)) * 180 / Math.PI);
        // Work the needed power backwards through the measured loss chain:
        // object ball must arrive at the pocket with ~0.4 m of roll to spare;
        // it keeps ~5/7 of what the collision gives it (slide phase), the
        // collision transfers cosθ of the cue's speed, the cue loses to cloth
        // over its leg, and the strike itself settles to ~0.6 of launch speed.
        const q = best.cuePath[0], g = best.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        // Banks carry a rail-inflated pace budget; direct pots just use the
        // object ball's run.
        const dOb = Math.max(0.1, best.paceRun !== undefined ? best.paceRun : best.travel - dCue);
        const vCue = contactSpeed(dOb, best.cut); // same pace the aim assumed
        const vLaunch = Math.sqrt(vCue * vCue + A * dCue) / SETTLE;
        // Cap the suggested power: hard shots rattle out of tight pockets.
        // Banks are allowed more — the cushion will bleed the excess anyway.
        best.power = Math.min(best.bank ? 1.0 : 0.85, vLaunch * Ball.MASS / MAX_IMPULSE);
        best.label = `${best.ball.id} ball → ${best.pocket.name}${best.bank ? ' (bank)' : ''}${best.rail ? ' (along the rail)' : ''}`;

        return best;
    }

    /** Compute the best shot, draw its path on the table, and return it.
        If targetBall is given, only consider shots on that ball. */
    recommend(targetBall){
        this.clear();

        const balls = targetBall ? [targetBall] : this.game.balls;
        const best = this.findBest(balls);
        if (!best) return null;

        this.drawShot(best);

        return best;
    }

    drawShot(shot){
        this.addLine(shot.cuePath, 0xffffff);
        this.addLine(shot.objectPath, 0x00ff88);
        this.addGhost(shot.cuePath[1], 0x00ff88);

        // Respect the aiming-lines toggle (T)
        this.group.visible = this.game.cueball.showTargetLine;
    }

    /** Draw a coach recommendation: whatever paths it has, plus fuzzy zones
        for the predicted resting places. Unlike drawShot this ignores the
        aiming-lines toggle — you asked for the advice, so you get to see it. */
    drawAdvice(advice){
        this.clear();
        if (advice.cuePath) this.addLine(advice.cuePath, 0xffffff);
        if (advice.objectPath) this.addLine(advice.objectPath, 0x00ff88);
        if (advice.ghost) this.addGhost(advice.ghost, 0x00ff88);
        // The rest predictions come from a one-cushion analytic model, not a
        // simulation — draw them as areas, never as a precise ghost ball.
        if (advice.cueRest) this.addZone(advice.cueRest, 0xffcc33);
        if (advice.objRest) this.addZone(advice.objRest, 0x00ff88);
        this.group.visible = this.group.children.length > 0;
    }

    /** Wireframe ball marking a required cue-ball position. */
    addGhost(p, color){
        const ghost = new THREE.Mesh(
            new THREE.SphereGeometry(Ball.RADIUS, 12, 12),
            new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.4 })
        );
        ghost.position.set(p.x, Ball.RADIUS, p.z);
        this.group.add(ghost);
    }

    /** A soft disc on the cloth: "the ball should end up around here". */
    addZone(p, color, radius = 0.16){
        const disc = new THREE.Mesh(
            new THREE.CircleGeometry(radius, 24),
            new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16,
                                          depthWrite: false, side: THREE.DoubleSide })
        );
        disc.rotation.x = -Math.PI / 2;
        disc.position.set(p.x, 0.004, p.z);
        this.group.add(disc);

        const ring = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(
                Array.from({ length: 33 }, (_, i) => {
                    const a = (i / 32) * Math.PI * 2;
                    return new THREE.Vector3(p.x + Math.cos(a) * radius, 0.005,
                                             p.z + Math.sin(a) * radius);
                })),
            new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 })
        );
        this.group.add(ring);
    }

    setVisible(value){
        this.group.visible = value && this.group.children.length > 0;
    }

    addLine(points2D, color){
        const pts = points2D.map(p => new THREE.Vector3(p.x, Ball.RADIUS, p.z));
        const geometry = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color }));
        this.group.add(line);
    }

    clear(){
        while (this.group.children.length){
            const child = this.group.children.pop();
            this.group.remove(child);
            if (child.geometry) child.geometry.dispose();
            if (child.material) child.material.dispose();
        }
        this.group.visible = false;
    }
}

export { AimAssist, RAIL_X, RAIL_Z, WALL_X, WALL_Z };
