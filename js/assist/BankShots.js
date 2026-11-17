import { Table } from '../physics/Table.js';
import { POT_SPARE, TABLES } from '../physics/tuning.js';
import { stunRun, bankOut, rollSpeedFor } from '../physics/ClothPath.js';

/**
 * One-cushion banks: where a ball must meet a cushion for its rebound to run
 * through a point, by the cloth and cushion models. The aim assist banks
 * object balls into pockets with these.
 */

// How far a bank's cushion contact (the ball's centre) must stay from the
// pockets so it meets straight cushion, not a jaw: `end` from each end of a
// cushion, `middle` either side of the middle of a long cushion (the side
// pocket). The pool tables use 0.1 m and 0.12 m.
const POOL_MARGINS = { end: 0.1, middle: 0.12 };
const margins = {};

/** The margins for `mode`. On the snooker table they come from its pocket
    layout: past the point where each jaw leaves the cushion, the same
    clearance Heyball's margins leave past its own jaws (0.65 ball radii at
    the corners, 1.47 at the middles), in the snooker ball's radii. */
export function bankMargins(mode){
    if (!Table.isSnooker(mode)) return POOL_MARGINS;
    if (!margins[mode]){
        const hey = TABLES.snooker, heyJaw = Table.mouths('snooker');
        const endPast = (POOL_MARGINS.end - (hey.length / 2 - heyJaw.corner)) / hey.ballRadius;
        const middlePast = (POOL_MARGINS.middle - heyJaw.side) / hey.ballRadius;
        const t = TABLES[mode], jaw = Table.mouths(mode);
        margins[mode] = { end: t.length / 2 - jaw.corner + endPast * t.ballRadius,
                          middle: jaw.side + middlePast * t.ballRadius };
    }
    return margins[mode];
}

/** Where a ball leaving A at `v` with topspin `wR` must meet `cushion`
    for its rebound to run through T. It may still be sliding at the
    cushion (a stunned ball comes off narrower than a rolling one), and it
    slides off it, so its roll runs along a line set back by the curve
    (H + offset). Returns the hit point H, that line's start `from`, the
    in and out directions, the speed off the rail and both legs, or null.
    Straight in comes straight back; a glancing hit runs on past T. The
    answer lies between, so it bisects on which side of T the rebound
    passes. */
function solveBank(A, T, cushion, v, wR){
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

/** The object-ball speed off the hit that, through this bank, still
    rolls `run` metres after the rail. */
function bankPace(bank, cushion, run){
    const need = rollSpeedFor(run);
    let lo = 0.05, hi = 12;
    for (let i = 0; i < 30; i++){
        const mid = (lo + hi) / 2;
        const reb = bankOut(bank.u, mid, 0, bank.tC, cushion.n);
        if (!reb || reb.speed < need) lo = mid; else hi = mid;
    }
    return hi;
}

/** The object ball's side of a one-cushion bank of `ball` off `cushion`
    into `pocket`: where it meets the cushion (H), its line in (u) and out,
    both legs and the pace it needs, or null when no such bank drops. None
    of it depends on where the cue ball is (the clear-path checks pass over
    the cue ball), so a search that only moves the cue ball can work it out
    once (AimAssist.fixedBalls). The line and the pace are solved together,
    since the pace moves the rebound (a firm ball is still sliding when it
    meets the cushion). */
export function bankLine(assist, ball, pocket, cushion){
    const cue = assist.game.cueball;
    const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
    let P = { x: pocket.x, z: pocket.z }, vOb = 4, bank = null;
    for (let pass = 0; pass < 4; pass++){
        bank = solveBank(C, P, cushion, vOb, 0);
        if (!bank) return null;
        P = assist.pocketTarget(pocket, bank.from);
        // Pace backwards: roll to spare past the pocket after the curve.
        vOb = bankPace(bank, cushion, bank.leg + POT_SPARE);
    }
    bank = solveBank(C, P, cushion, vOb, 0);
    if (!bank) return null;
    const { H, from, u, out, tC, leg } = bank;
    if (tC <= 0.02) return null;

    // Cushion contact must be on the rail, not in a pocket mouth.
    const { end, middle } = bankMargins(assist.game.mode);
    if (cushion.axis === 'z' && (Math.abs(H.x) > Table.LENGTH / 2 - end || Math.abs(H.x) < middle)) return null;
    if (cushion.axis === 'x' && Math.abs(H.z) > Table.WIDTH / 2 - end) return null;

    if (assist.sweepBlocked(C, u, tC, [cue, ball])) return null;
    if (assist.sweepBlocked(from, out, leg - 0.02, [cue, ball])) return null;

    const approach = out.x * pocket.dir.x + out.z * pocket.dir.z;
    if (approach < pocket.minApproach) return null;

    // As a straight run, the pace this bank needs from the object ball.
    const paceRun = stunRun(vOb) - POT_SPARE;
    return { C, H, P, u, tC, leg, approach, paceRun };
}

/** A one-cushion bank of `ball` off `cushion` into `pocket`, as an
    AimAssist shot, or null: its `line` (bankLine, worked out here unless
    given) and the cue ball's stroke onto it. */
export function evaluateBank(assist, ball, pocket, cushion, cue, line = bankLine(assist, ball, pocket, cushion)){
    if (!line) return null;
    const { C, H, P, u, tC, leg, approach, paceRun } = line;
    const result = assist.evaluateDirectLike(ball, u, cue, paceRun);
    if (!result) return null;

    return {
        ball, pocket,
        bank: true,
        aimDir: result.aimDir,
        cut: result.cut,
        travel: result.distQG + tC + leg,
        paceRun,
        score: 0.2 * approach * result.cut * result.cut / (1 + result.distQG + tC + leg),
        cuePath: [result.Q, result.G],
        objectPath: [{ ...C }, { ...H }, { ...P }],
    };
}
