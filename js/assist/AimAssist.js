import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { railRebound } from '../physics/Cushion.js';
import { simulateShot } from '../physics/ShadowSim.js';
import { MAX_IMPULSE, SETTLE, ROLL_LOSS, SLIDE_KEEP, RAIL_X, RAIL_Z } from '../physics/tuning.js';
import { isCloth } from '../physics/mode.js';
import { stunSpeedFor, stunRun, contactFor, strengthFor, bankOut, rollSpeedFor } from '../physics/ClothPath.js';

const D = Ball.RADIUS * 2; // ball diameter
const POT_MARGIN = 0.4;    // metres of roll to spare past the pocket
// The new physics' rolling resistance carries a ball much further, so the
// same arrival pace (~0.3 m/s) is half a metre of roll to spare.
const POT_SPARE = 0.5;
// The A key's pace (new physics): a natural stroke, with the object ball
// rolling on well past the pocket, firmer on billiards' wide pockets. The AI,
// coach and position search keep POT_SPARE as their base pace.
const HINT_SPARE = { snooker: 2, billiards: 3 };
const RAIL_PACE = 1.2;       // new physics: extra contact pace for along-the-rail pots
const RAIL_STANDOFF = 0.055; // how far off the rail a ball still counts as a rail ball

/** Cue speed at object-ball contact for a pot: enough that the object ball
    reaches the pocket dOb away with margin (`spare` metres of roll past it in
    the new physics), through a cut of cosine `cut`. */
function contactSpeed(dOb, cut, spare = POT_SPARE){
    if (isCloth()) return contactFor(stunSpeedFor(dOb + spare), cut);
    const vOb = Math.sqrt(ROLL_LOSS * (dOb + POT_MARGIN));
    return vOb / (SLIDE_KEEP * Math.max(0.2, cut));
}

/**
 * Finds the best pot from the current position with ghost-ball geometry,
 * falling back to rail shots and one-cushion banks, and draws shots and
 * coach advice on the table.
 */
class AimAssist {
    constructor(game){
        this.game = game;

        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);

        // dir = unit vector pointing from the table into the pocket mouth.
        // A shot is only makeable if the object ball approaches roughly
        // along dir; how roughly depends on the mode's pocket size. Positions
        // come from the table layout in setMode.
        this.pockets = [
            { name: 'corner pocket', sx: -1, sz: -1, corner: true },
            { name: 'corner pocket', sx:  1, sz: -1, corner: true },
            { name: 'corner pocket', sx: -1, sz:  1, corner: true },
            { name: 'corner pocket', sx:  1, sz:  1, corner: true },
            { name: 'side pocket',   sx:  0, sz: -1, corner: false },
            { name: 'side pocket',   sx:  0, sz:  1, corner: false },
        ];

        this.setMode(game.mode || 'snooker');

        // Ball-centre lines where a ball meets each cushion, with the normal
        // pointing back into the table.
        this.cushions = [
            { axis: 'z', v:  RAIL_Z, n: { x: 0, z: -1 } },
            { axis: 'z', v: -RAIL_Z, n: { x: 0, z:  1 } },
            { axis: 'x', v:  RAIL_X, n: { x: -1, z: 0 } },
            { axis: 'x', v: -RAIL_X, n: { x:  1, z: 0 } },
        ];
    }

    /** Place the pockets for the mode's layout and set the acceptable
        approach-angle window for each pocket type. Snooker jaws are tight;
        billiards pockets take much wider approaches. */
    setMode(mode){
        const layout = Table.layout(mode);
        for (const pocket of this.pockets){
            const p = layout.pockets.find(q => q.sx === pocket.sx && q.sz === pocket.sz);
            pocket.x = p.hole.x;
            pocket.z = p.hole.z;
            pocket.dir = { x: p.axis.x, z: p.axis.z };
        }

        const deg = a => Math.cos(a * Math.PI / 180);
        // Measured in-engine: past these approach angles the pocket rattles.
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
        the hole centre only works dead on the pocket line: the jaw wedges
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

    /** Pot for a ball on or near a cushion, rolled along the rail into the
        adjacent corner. These drop when they hug the rail into the jaw: the
        jaws lead a ball rubbing the cushion into the hole, while one that
        drifts off it meets the far jaw (on Heyball's tight pockets, from
        about half a degree). The rail forgives thin contact, so the cut limit
        is relaxed. */
    evaluateRailShot(ball, pocket, cue){
        if (!pocket.corner) return null;
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const sx = Math.sign(pocket.x), sz = Math.sign(pocket.z);
        const mouths = Table.mouths(this.game.mode);

        // The two rails meeting at this corner. The target is where the jaw
        // leaves the rail, a few mm into the cushion, so the ball rubs along
        // the cushion into the pocket rather than drifting off it.
        const INTO = 0.005;
        const candidates = [];
        // long rail (z = ±RAIL_Z), running along x
        const longStand = Math.abs(C.z - sz * RAIL_Z);
        if (longStand < RAIL_STANDOFF && (pocket.x - C.x) * sx > 0.12){
            // A hug-line run must not cross the middle pocket mouth
            const nearX = Math.min(Math.abs(C.x), Math.abs(pocket.x));
            if (!(C.x * pocket.x < 0 || nearX < 0.12)){
                candidates.push({ x: sx * mouths.corner, z: sz * (RAIL_Z + INTO),
                                  into: { x: 0, z: sz }, stand: longStand });
            }
        }
        // short rail (x = ±RAIL_X), running along z
        const shortStand = Math.abs(C.x - sx * RAIL_X);
        if (shortStand < RAIL_STANDOFF && (pocket.z - C.z) * sz > 0.12){
            candidates.push({ x: sx * (RAIL_X + INTO), z: sz * mouths.short,
                              into: { x: sx, z: 0 }, stand: shortStand, tol: 0.03 });
        }

        let best = null;
        for (const T of candidates){
            let ux = T.x - C.x, uz = T.z - C.z;
            const dOb = Math.hypot(ux, uz);
            if (dOb < 1e-6) continue;
            ux /= dOb; uz /= dOb;

            // Rail squeeze: a ball struck while pressed against the cushion
            // deflects away from it beyond normal throw (~6-7° on mid cuts,
            // ~14° thin, fading with stand-off). Aiming into the cushion only
            // amplifies it, so it limits which rail shots are makeable.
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
                bank: false, rail: true, target: { x: T.x, z: T.z },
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

    /** Where a ball rolling from A must meet `cushion` for the cushion
        model's rebound to run through T, arriving at `speed`. A rolling ball
        comes off wider than it went in, so this is not the mirror point.
        Returns the hit point H, the in and out directions, both legs and the
        share of speed the rubber keeps, or null. */
    solveBank(A, T, cushion, speed){
        const n = cushion.n;
        const at = s => cushion.axis === 'z' ? { x: s, z: cushion.v } : { x: cushion.v, z: s };
        const inside = p => cushion.axis === 'z' ? (p.z - cushion.v) * n.z : (p.x - cushion.v) * n.x;
        if (inside(A) <= 0 || inside(T) <= 0) return null;

        const along = cushion.axis === 'z' ? 'x' : 'z';
        const trial = s => {
            const H = at(s);
            let ux = H.x - A.x, uz = H.z - A.z;
            const tC = Math.hypot(ux, uz);
            ux /= tC; uz /= tC;
            const reb = railRebound({ x: ux, z: uz }, speed, n);
            if (!reb) return null;
            const dx = T.x - H.x, dz = T.z - H.z;
            return { H, u: { x: ux, z: uz }, out: reb.dir, keep: reb.speed / speed, tC,
                     leg: Math.hypot(dx, dz), miss: reb.dir.x * dz - reb.dir.z * dx };
        };

        // Straight in comes straight back; a glancing hit runs on past T. The
        // answer lies between, so bisect on which side of T the rebound passes.
        let lo = A[along], hi = T[along];
        let fLo = trial(lo);
        const fHi = trial(hi);
        if (!fLo || !fHi || Math.sign(fLo.miss) === Math.sign(fHi.miss)) return null;
        let best = fLo;
        for (let i = 0; i < 40; i++){
            const mid = (lo + hi) / 2;
            const f = trial(mid);
            if (!f) return null;
            best = f;
            if (Math.sign(f.miss) === Math.sign(fLo.miss)){ lo = mid; fLo = f; } else hi = mid;
        }
        return best;
    }

    /** New physics: like solveBank, for a ball leaving A at `v` with topspin
        `wR`. It may still be sliding at the cushion (a stunned ball comes off
        narrower than a rolling one), and it slides off it, so its roll runs
        along a line set back by the curve (H + offset). */
    solveBankCloth(A, T, cushion, v, wR){
        const n = cushion.n;
        const at = s => cushion.axis === 'z' ? { x: s, z: cushion.v } : { x: cushion.v, z: s };
        const inside = p => cushion.axis === 'z' ? (p.z - cushion.v) * n.z : (p.x - cushion.v) * n.x;
        if (inside(A) <= 0 || inside(T) <= 0) return null;

        const along = cushion.axis === 'z' ? 'x' : 'z';
        const trial = s => {
            const H = at(s);
            let ux = H.x - A.x, uz = H.z - A.z;
            const tC = Math.hypot(ux, uz);
            if (tC < 1e-6) return null;
            ux /= tC; uz /= tC;
            const reb = bankOut({ x: ux, z: uz }, v, wR, tC, n);
            if (!reb) return null;
            const from = { x: H.x + reb.offset.x, z: H.z + reb.offset.z };
            const dx = T.x - from.x, dz = T.z - from.z;
            return { H, from, u: { x: ux, z: uz }, out: reb.dir, speed: reb.speed, tC,
                     leg: Math.hypot(dx, dz), miss: reb.dir.x * dz - reb.dir.z * dx };
        };

        let lo = A[along], hi = T[along];
        let fLo = trial(lo);
        const fHi = trial(hi);
        if (!fLo || !fHi || Math.sign(fLo.miss) === Math.sign(fHi.miss)) return null;
        let best = fLo;
        for (let i = 0; i < 40; i++){
            const mid = (lo + hi) / 2;
            const f = trial(mid);
            if (!f) return null;
            best = f;
            if (Math.sign(f.miss) === Math.sign(fLo.miss)){ lo = mid; fLo = f; } else hi = mid;
        }
        return best;
    }

    /** New physics: the object-ball speed off the hit that, through this
        bank, still rolls `run` metres after the rail. */
    bankPace(bank, cushion, run){
        const need = rollSpeedFor(run);
        let lo = 0.05, hi = 12;
        for (let i = 0; i < 30; i++){
            const mid = (lo + hi) / 2;
            const reb = bankOut(bank.u, mid, 0, bank.tC, cushion.n);
            if (!reb || reb.speed < need) lo = mid; else hi = mid;
        }
        return hi;
    }

    evaluateBank(ball, pocket, cushion, cue){
        if (isCloth()) return this.evaluateBankCloth(ball, pocket, cushion, cue);
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };

        // The arrival pace nudges the rebound (a slow ball dies more on the
        // rubber), and the hit point moves the pocket's aim point, so solve,
        // re-pace and solve again.
        let P = { x: pocket.x, z: pocket.z }, vRail = 1, bank = null, v0 = 0;
        for (let pass = 0; pass < 3; pass++){
            bank = this.solveBank(C, P, cushion, vRail);
            if (!bank) return null;
            P = this.pocketTarget(pocket, bank.H);
            // Pace backwards: roll to spare past the pocket, the rubber's
            // share, then the first leg.
            const vOut = Math.sqrt(ROLL_LOSS * (bank.leg + POT_MARGIN));
            vRail = vOut / bank.keep;
            v0 = Math.sqrt(vRail * vRail + ROLL_LOSS * bank.tC);
        }
        const { H, u, out, tC, leg } = bank;
        if (tC <= 0.02) return null;

        // Cushion contact must be on the rail, not in a pocket mouth
        if (cushion.axis === 'z' && (Math.abs(H.x) > Table.LENGTH / 2 - 0.1 || Math.abs(H.x) < 0.12)) return null;
        if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) return null;

        // As a straight run, the pace this bank needs from the object ball.
        const paceRun = v0 * v0 / ROLL_LOSS - POT_MARGIN;
        const result = this.evaluateDirectLike(ball, u, cue, paceRun);
        if (!result) return null;

        // Both legs of the object ball's journey must be clear
        if (this.sweepBlocked(C, u, tC, [cue, ball])) return null;
        if (this.sweepBlocked(H, out, leg - 0.02, [cue, ball])) return null;

        // Final leg must still enter the pocket mouth cleanly
        const approach = out.x * pocket.dir.x + out.z * pocket.dir.z;
        if (approach < pocket.minApproach) return null;

        return {
            ball, pocket,
            bank: true,
            aimDir: result.aimDir,
            cut: result.cut,
            travel: result.distQG + tC + leg,
            paceRun,
            score: 0.2 * approach * result.cut * result.cut / (1 + result.distQG + tC + leg),
            cuePath: [result.Q, result.G],
            objectPath: [C, H, P],
        };
    }

    /** New physics bank: the line and the pace are solved together, since
        the pace moves the rebound (a firm ball is still sliding when it
        meets the cushion). */
    evaluateBankCloth(ball, pocket, cushion, cue){
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        let P = { x: pocket.x, z: pocket.z }, vOb = 4, bank = null;
        for (let pass = 0; pass < 4; pass++){
            bank = this.solveBankCloth(C, P, cushion, vOb, 0);
            if (!bank) return null;
            P = this.pocketTarget(pocket, bank.from);
            // Pace backwards: roll to spare past the pocket after the curve.
            vOb = this.bankPace(bank, cushion, bank.leg + POT_SPARE);
        }
        bank = this.solveBankCloth(C, P, cushion, vOb, 0);
        if (!bank) return null;
        const { H, from, u, out, tC, leg } = bank;
        if (tC <= 0.02) return null;

        // Cushion contact must be on the rail, not in a pocket mouth
        if (cushion.axis === 'z' && (Math.abs(H.x) > Table.LENGTH / 2 - 0.1 || Math.abs(H.x) < 0.12)) return null;
        if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - 0.1) return null;

        // As a straight run, the pace this bank needs from the object ball.
        const paceRun = stunRun(vOb) - POT_SPARE;
        const result = this.evaluateDirectLike(ball, u, cue, paceRun);
        if (!result) return null;

        if (this.sweepBlocked(C, u, tC, [cue, ball])) return null;
        if (this.sweepBlocked(from, out, leg - 0.02, [cue, ball])) return null;

        const approach = out.x * pocket.dir.x + out.z * pocket.dir.z;
        if (approach < pocket.minApproach) return null;

        return {
            ball, pocket,
            bank: true,
            aimDir: result.aimDir,
            cut: result.cut,
            travel: result.distQG + tC + leg,
            paceRun,
            score: 0.2 * approach * result.cut * result.cut / (1 + result.distQG + tC + leg),
            cuePath: [result.Q, result.G],
            objectPath: [C, H, P],
        };
    }

    /** Ghost/cut/clearance math for a wanted object-ball direction `u`. The
        ghost is rotated to cancel collision throw at the contact speed
        estimated from `dOb` (the object ball's run). `minCut` relaxes the cut
        limit for rail shots. */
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
        // Steeper than ~63° rattles or misses more often than it drops,
        // except along a rail (see minCut).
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
        // The ghost position must not sit inside a cushion.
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

    /** Where the current aim line would send `ball`: the cue ball meets it
        with its centre at I, one diameter away, so it leaves along C - I. An
        aim that misses entirely reads as a pure graze, which still says
        which side was meant. */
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

    /** The pot the player is lining up on `ball`, not necessarily the best:
        the makeable pot whose line best matches where the current aim would
        send the ball. Banks are left out. */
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
                // Match against the aim's departure, or the shot's own score
                // with no usable aim.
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

    /** Best shot among `balls`, fully worked out (aim, cut, power) but not drawn. */
    findBest(balls){
        return this.candidates(balls)[0] || null;
    }

    /** Every pot on `balls`, best first: direct and along-the-rail pots,
        then one-cushion banks (always with `banks`, otherwise only when
        there is no direct pot). Each comes with its power and label, the
        power for `spare` metres of roll past the pocket (new physics). */
    candidates(balls, banks = false, spare = POT_SPARE){
        const cue = this.game.cueball;
        const live = balls.filter(ball => ball !== cue && !ball.fallen);
        const byScore = (a, b) => b.score - a.score;

        const direct = [];
        for (const ball of live){
            for (const pocket of this.pockets){
                const c = this.evaluateDirect(ball, pocket, cue);
                if (c) direct.push(c);
                const r = this.evaluateRailShot(ball, pocket, cue);
                if (r) direct.push(r);
            }
        }
        direct.sort(byScore);

        const banked = [];
        if (banks || !direct.length){
            for (const ball of live){
                for (const pocket of this.pockets){
                    for (const cushion of this.cushions){
                        const c = this.evaluateBank(ball, pocket, cushion, cue);
                        if (c) banked.push(c);
                    }
                }
            }
            banked.sort(byScore);
        }
        return [...direct, ...banked].map(shot => this.finish(shot, spare));
    }

    /** Cut angle, suggested power and label for a candidate. */
    finish(best, spare = POT_SPARE){
        best.cutDeg = Math.round(Math.acos(Math.min(1, best.cut)) * 180 / Math.PI);
        // Power worked backwards through the measured losses (classic): the
        // object ball arrives with ~0.4 m of roll to spare, keeps ~5/7 through
        // its slide, gets cosθ of the cue's speed; the cue loses to the cloth
        // on its leg, and the strike settles to ~0.6 of launch speed.
        const q = best.cuePath[0], g = best.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        // Banks carry a rail-inflated pace budget; direct pots just use the
        // object ball's run.
        const dOb = Math.max(0.1, best.paceRun !== undefined ? best.paceRun : best.travel - dCue);
        const vCue = contactSpeed(dOb, best.cut); // same pace the aim assumed
        let power;
        if (isCloth()){
            // The new physics: the stroke that brings the cue ball there at
            // that pace with the tip where the pad has it (an off-centre hit
            // leaves slower, draw wears off on the way). Kept for the coach
            // and position search, which try other tips at the same contact.
            // A rail ball is driven a little into the cushion and loses that
            // part of its pace on the rubber.
            // A firmer `spare` only raises the suggested power; a bank keeps
            // the pace its line was solved for.
            const rail = best.rail ? RAIL_PACE : 1;
            best.vContact = vCue * rail;
            best.dCue = dCue;
            const v = spare === POT_SPARE || best.bank ? best.vContact
                    : contactSpeed(dOb, best.cut, spare) * rail;
            power = strengthFor(v, this.game.cueball.spin, dCue) / MAX_IMPULSE;
        } else {
            const vLaunch = Math.sqrt(vCue * vCue + ROLL_LOSS * dCue) / SETTLE;
            power = vLaunch * Ball.MASS / MAX_IMPULSE;
        }
        // Cap the suggested power: hard shots rattle out of tight pockets.
        // Banks are allowed more; the cushion bleeds the excess.
        best.power = Math.min(best.bank ? 1.0 : 0.85, power);
        best.label = `${best.ball.id} ball → ${best.pocket.name}${best.bank ? ' (bank)' : ''}${best.rail ? ' (along the rail)' : ''}`;
        return best;
    }

    /** Compute the best shot, draw its path on the table, and return it.
        If targetBall is given, only consider shots on that ball. `natural`:
        suggest the A key's natural pace rather than the base pace. */
    recommend(targetBall, natural = false){
        this.clear();

        const balls = targetBall ? [targetBall] : this.game.balls;
        const spare = natural ? HINT_SPARE[this.game.mode] || POT_SPARE : POT_SPARE;
        const list = this.candidates(balls, true, spare);
        if (!list.length) return null;

        // The best pot the table's own physics confirms: the top candidate
        // gets the most tries, the next few a quick check each. If none
        // drops, the top one as estimated.
        const best = list.slice(0, 4).find((shot, i) => this.verify(shot, i ? 3 : 6)) || list[0];
        this.drawShot(best);

        return best;
    }

    /** Play `shot` through the table's own physics (as it stands, with the
        cue ball's current spin) and walk its aim onto a line that drops: the
        throw model behind the ghost-ball aim is good to a degree or two,
        which tight pockets don't forgive. An aim turned one way sends the
        object ball the other way, about d/2R times as far, so each miss
        turns the aim by the departure error over that lever, refined by
        secant once two tries are in. A try whose departure is already on
        the line but still misses (a jaw) shifts the line a little either
        side. Keeps the aim (and ghost) of the first try that drops in the
        shot's pocket; returns whether one did. */
    verify(shot, tries = 6){
        const ball = shot.ball, cue = this.game.cueball;
        const C = shot.objectPath[0], W = shot.target || shot.objectPath[1];
        const Q = shot.cuePath[0], G = shot.cuePath[1];
        const lever = Math.hypot(G.x - Q.x, G.z - Q.z) / D;
        const base = Math.atan2(shot.aimDir.z, shot.aimDir.x);
        const spin = { x: cue.spin.x, y: cue.spin.y };
        const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
        const line = Math.atan2(W.z - C.z, W.x - C.x);
        let want = line, delta = 0, prev = null, nudges = 0;
        for (let i = 0; i < tries; i++){
            const dir = { x: Math.cos(base + delta), z: Math.sin(base + delta) };
            const r = simulateShot(this.game, { dir, impulse: shot.power * MAX_IMPULSE, spin });
            if (this.droppedIn(r, ball.id, shot.pocket)){
                shot.aimDir = dir;
                shot.cuePath = [Q, this.ghostOn(Q, dir, C) || G];
                return true;
            }
            const dep = r.objDeparture.get(ball.id);
            if (!dep) return false;
            let err = wrap(Math.atan2(dep.z, dep.x) - want);
            if (Math.abs(err) > 0.35) return false;
            if (Math.abs(err) < 0.0005){
                nudges++;
                want = line + 0.005 * Math.ceil(nudges / 2) * (nudges % 2 ? 1 : -1);
                err = wrap(Math.atan2(dep.z, dep.x) - want);
                prev = null;
            }
            let slope = -lever;
            if (prev && Math.abs(delta - prev.delta) > 1e-7){
                const s = (err - prev.err) / (delta - prev.delta);
                if (s < -0.2 * lever && s > -5 * lever) slope = s;
            }
            prev = { delta, err };
            delta -= err / slope;
        }
        return false;
    }

    /** Whether ball `id` dropped in `pocket` in a simulateShot result. */
    droppedIn(r, id, pocket){
        const at = r.dropAt.get(id);
        if (!at) return false;
        let nearest = null, best = Infinity;
        for (const p of this.pockets){
            const d = Math.hypot(p.x - at.x, p.z - at.z);
            if (d < best){ best = d; nearest = p; }
        }
        return nearest === pocket;
    }

    /** Where a cue ball sent from Q along `dir` meets the ball at C, or null
        if it passes. */
    ghostOn(Q, dir, C){
        const wx = C.x - Q.x, wz = C.z - Q.z;
        const along = wx * dir.x + wz * dir.z;
        const perpSq = wx * wx + wz * wz - along * along;
        if (along <= 0 || perpSq >= D * D) return null;
        const t = along - Math.sqrt(D * D - perpSq);
        return { x: Q.x + dir.x * t, z: Q.z + dir.z * t };
    }

    drawShot(shot){
        this.addLine(shot.cuePath, 0xffffff);
        this.addLine(shot.objectPath, 0x00ff88);
        this.addGhost(shot.cuePath[1], 0x00ff88);

        // Respect the aiming-lines toggle (T)
        this.group.visible = this.game.cueball.showTargetLine;
    }

    /** Draw a coach recommendation: its paths plus soft zones for the
        predicted resting places. Ignores the aim-line toggle. */

    drawAdvice(advice){
        this.clear();
        if (advice.cuePath) this.addLine(advice.cuePath, 0xffffff);
        if (advice.objectPath) this.addLine(advice.objectPath, 0x00ff88);
        if (advice.ghost) this.addGhost(advice.ghost, 0x00ff88);
        // The rest predictions are analytic, so draw them as areas.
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

export { AimAssist };
