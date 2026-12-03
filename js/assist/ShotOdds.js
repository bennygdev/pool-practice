import { Ball } from '../physics/Ball.js';
import { MAX_IMPULSE, MAX_TIP, onTableChange } from '../physics/tuning.js';
import { cueAt, objectSpeed, rollSpeedFor, stunRun } from '../physics/ClothPath.js';
import { squirtAngle } from '../physics/Cloth.js';
import { playableStroke, strokeComfort } from '../physics/CueReach.js';

/**
 * Pot chance: how likely a shooter with a given execution error is to pot a
 * shot, worked out the way the error actually spreads.
 *
 *   1. The cue ball leaves off line by the shooter's aim error (bigger on
 *      firmer strokes, PACE_ERR_GAIN) plus the squirt of a tip that lands a
 *      little left or right of where it was meant to.
 *   2. Contact moves with it, and the object ball's line swings by
 *      (1 + d / (2R·cos cut)) times as much (Dr. Dave, TP 3.4): long cue-ball
 *      runs and thin cuts magnify the error.
 *   3. Over the object ball's run D to the pocket that becomes a sideways
 *      miss, and the pocket accepts a window that depends on the approach
 *      angle and the pace (measured from our own pocket physics with
 *      test/odds.browser.js; slow balls dropping off a jaw make angled
 *      corner pockets play wide on one side).
 *   4. P = Φ(hi/σ) − Φ(lo/σ) for the window [lo, hi] and the spread σ.
 *
 * Rail and bank shots spread the same way with their own tolerances, and a
 * path passing close to another ball can be kissed off line. The tables and
 * constants are fitted against thousands of simulated AI shots.
 */

/** Aim error grows with pace: ×1 at a feather touch up to ×(1 + this) at full
    power. Shared with AIPlayer, which applies the error this models. */
export const PACE_ERR_GAIN = 0.9;

let R;
onTableChange(() => { R = Ball.RADIUS; });
const DEG = Math.PI / 180;

// Banks. The rebound angle moves with pace, so a stroke's power error
// scatters it: σ ≈ this many degrees per unit of relative power error. And
// even a perfectly struck bank only drops if its line is right: the shadow
// search's corrected line drops ~85% (69-92% by layout), AimAssist's solved
// line ~60% (51-67%). Fitted on 125-250 banks per level (test/odds.browser.js).
const BANK_SCATTER_PER_POWER = 17;
const BANK_RELIABILITY = { searched: 0.85, planned: 0.6 };

// Pocket acceptance windows, mm either side of AimAssist's aim point at the
// pocket, for a rolling object ball 0.8 m out. Rows: approach angle off the
// pocket axis 0, 5, 10 … ° (positive as AimAssist.pocketTarget measures it;
// negative mirrors). Columns: arrival speed 0.3, 0.8, 1.5, 2.5 m/s. null: no
// window (the aim line itself rattles out). Each cell averages the window at
// +α with the mirrored one at -α (test/odds.browser.js, table()). Keyed by
// table mode ('snooker' is Heyball).
const SPEEDS = [0.3, 0.8, 1.5, 2.5];
const WINDOWS = {
    billiards: {
        corner: [
            [[-41.9, 41.9], [-42.2, 42.2], [-39.7, 39.7], [-39.4, 39.4]],
            [[-39.5, 44.1], [-39.0, 43.7], [-36.3, 40.7], [-37.4, 41.3]],
            [[-36.2, 45.1], [-35.9, 45.6], [-34.0, 41.6], [-41.0, 43.1]],
            [[-40.6, 45.3], [-37.1, 45.9], [-29.6, 42.0], [-29.9, 41.6]],
            [[-67.9, 44.9], [-71.4, 44.7], [-26.4, 42.3], [-25.2, 40.8]],
            [[-95.0, 43.1], [-89.5, 43.7], [-21.8, 39.8], [-22.3, 40.1]],
            [[-118.3, 40.7], [-110.3, 41.2], [-50.4, 38.5], [-17.4, 36.8]],
            [[-140.5, 37.4], [-133.2, 37.8], [-79.1, 33.9], [-46.6, 29.8]],
            [[-165.1, 33.0], [-159.9, 33.2], [-111.2, 22.0], [-83.9, 17.1]],
        ],
        side: [
            [[-47.6, 47.6], [-46.5, 46.5], [-45.6, 45.6], [-45.3, 45.3]],
            [[-48.1, 46.4], [-47.1, 45.0], [-45.1, 43.5], [-46.1, 44.2]],
            [[-48.0, 44.7], [-46.7, 43.0], [-46.1, 41.1], [-46.7, 42.8]],
            [[-46.2, 43.3], [-45.5, 41.9], [-43.8, 40.1], [-44.8, 41.1]],
            [[-39.5, 45.6], [-38.8, 44.1], [-37.4, 42.6], [-37.0, 42.8]],
            [[-32.8, 47.1], [-32.1, 45.6], [-30.7, 44.5], [-31.4, 44.0]],
            [[-25.2, 48.3], [-24.3, 46.9], [-23.7, 45.7], [-23.2, 44.7]],
            [[-17.4, 48.7], [-16.7, 47.4], [-16.7, 46.4], [-17.1, 45.4]],
            [[-9.4, 48.7], [-9.0, 47.0], [-8.5, 46.5], [-8.7, 45.6]],
            [[-1.1, 47.9], [-0.8, 46.7], [-0.6, 43.1], [-0.5, 41.9]],
        ],
    },
    snooker: {
        corner: [
            [[-32.6, 32.6], [-31.7, 31.7], [-28.0, 28.0], [-26.8, 26.8]],
            [[-32.4, 31.9], [-31.4, 30.2], [-27.6, 27.4], [-27.4, 25.8]],
            [[-31.4, 30.4], [-30.6, 28.8], [-28.1, 25.5], [-25.8, 23.8]],
            [[-29.8, 28.3], [-29.0, 26.3], [-26.3, 22.9], [-25.2, 20.8]],
            [[-27.3, 25.2], [-26.4, 22.8], [-24.5, 20.1], [-24.3, 0.6]],
            [[-36.3, 21.1], [-23.7, 18.7], [-22.4, 15.9], [-21.2, 15.0]],
            [[-49.8, 16.5], [-34.8, 13.8], [-19.3, 10.9], [-19.4, 9.6]],
            [[-64.9, 11.2], [-52.0, 8.7], [-33.4, 5.4], [-16.9, 3.6]],
            [[-22.7, 4.9], [-70.2, 2.3], null, null],
        ],
        side: [
            [[-33.6, 33.6], [-32.2, 32.2], [-29.3, 29.3], [-28.4, 28.4]],
            [[-33.7, 32.7], [-32.9, 31.2], [-29.6, 27.7], [-29.2, 27.3]],
            [[-33.2, 31.4], [-31.8, 29.9], [-30.1, 26.7], [-29.8, 25.5]],
            [[-30.8, 30.4], [-30.1, 28.3], [-27.9, 25.6], [-27.9, 24.3]],
            [[-23.9, 33.2], [-22.9, 31.3], [-21.1, 27.1], [-20.5, 26.8]],
            [[-16.1, 35.5], [-15.4, 32.7], [-14.0, 28.7], [-14.2, 29.0]],
            [[-8.4, 36.6], [-7.6, 33.9], [-6.8, 30.5], [-5.9, 30.8]],
            [null, null, null, null],
        ],
    },
    // The 12 ft snooker table, measured the same way with the snooker ball
    // and cloth, against its own aim points (AimAssist's POCKET_AIM): the
    // windows stay near centred, narrowing from about ±28 mm straight in.
    // Each edge is walked out in 1 mm steps and a miss only counts once the
    // next 3 mm miss too: the jaws have rattle slivers under 1 mm wide
    // inside the window.
    // Rows run to 40° in the corners (a ball 0.8 m out can't come from
    // wider) and 45° in the middles. Measured from 0.3 to 2.5 m out, a long
    // pot's window narrows about as pocketWindow's distance scale has it
    // (0.94 of the 0.8 m width at 2.5 m, the scale 0.90); close in it widens
    // less than the scale gives (1.04 at 0.5 m, the scale 1.18), as on
    // Heyball (1.07), so the scale stays shared.
    snooker12: {
        corner: [
            [[-29.3, 29.3], [-28.7, 28.7], [-27.0, 27.0], [-25.9, 25.9]],
            [[-28.5, 29.3], [-27.9, 28.5], [-25.7, 26.3], [-25.2, 25.7]],
            [[-26.8, 28.5], [-26.6, 27.7], [-24.8, 25.2], [-24.2, 25.1]],
            [[-24.6, 26.9], [-24.0, 25.8], [-22.5, 23.4], [-22.8, 24.3]],
            [[-21.6, 24.9], [-21.3, 23.3], [-20.3, 21.0], [-20.8, 22.9]],
            [[-18.3, 21.8], [-17.6, 20.3], [-16.8, 18.1], [-16.7, 18.7]],
            [[-14.4, 18.4], [-13.8, 16.8], [-13.5, 14.5], [-13.9, 14.4]],
            [[-23.3, 14.1], [-16.2, 12.1], [-11.1, 10.1], [-9.6, 10.0]],
            [[-32.6, 9.4], [-25.9, 6.8], [-23.9, 5.8], [-20.4, 6.5]],
        ],
        side: [
            [[-30.9, 30.9], [-30.1, 30.1], [-27.9, 27.9], [-27.7, 27.7]],
            [[-30.7, 30.4], [-30.3, 29.3], [-28.6, 27.8], [-27.7, 26.8]],
            [[-29.9, 29.1], [-29.2, 28.1], [-28.4, 26.8], [-27.1, 25.6]],
            [[-28.2, 27.1], [-27.5, 25.7], [-26.1, 24.7], [-25.8, 24.0]],
            [[-26.2, 24.8], [-25.6, 23.2], [-24.7, 21.9], [-24.1, 21.9]],
            [[-23.4, 21.8], [-22.8, 20.1], [-22.3, 18.8], [-22.3, 19.1]],
            [[-19.8, 18.0], [-19.5, 16.7], [-19.1, 15.8], [-18.8, 15.7]],
            [[-15.6, 13.9], [-15.4, 12.6], [-15.3, 11.4], [-15.2, 11.4]],
            [[-11.1, 9.5], [-11.0, 8.3], [-10.7, 7.7], [-10.7, 7.2]],
            [[-6.5, 4.7], [-6.4, 2.8], [-6.6, 1.8], [-6.8, 2.0]],
        ],
    },
};

// Rail pots (AimAssist.evaluateRailShot): a ball on or near a cushion, struck
// along it into the corner. The window is how far (degrees) the object ball's
// line can turn off the aim assist's planned line and still drop, positive
// away from the cushion. Measured on our own physics: the planned pot (centre
// ball, its own pace, the cue ball 0.6 m back) played live with the cue's aim
// swept in 0.01° steps over ±0.5°, the widest band that drops halved to
// 0.001° at each edge, then turned into the object ball's line by the
// ghost-ball lever 1 + d/(2R cos cut). It holds what the stroke really does:
// a cut throws a ball pressed against the cushion into it and off it again
// (at some cuts the planned line itself misses, so the window sits to one
// side), and the cue ball meets the cushion first. Edges at the sweep's
// ±0.5° are stored as reached (the window is at least that wide): there the
// cue ball meets the cushion first and still drives the ball down the rail.
// `frozen`: the ball touching its cushion; `off`: 2 cm from it, where the
// ball runs into the cushion at a slant and hugs it (measured at cuts a few
// degrees under the columns', resampled onto them). Being frozen is what
// narrows the window: 5 and 10 mm off, the narrow side is already within
// 0.3° of the 2 cm one, so the blend runs over RAIL_OFF. Rows: the ball's run
// to the pocket point (RAIL_RUNS, m); columns: RAIL_CUTS (degrees).
const RAIL_OFF = 0.005;
const RAIL_CUTS = [5, 20, 35, 50, 65];
const RAIL_RUNS = {
    snooker:   [0.356, 0.605, 1.004],
    billiards: [0.362, 0.611, 1.010],
    snooker12: [0.351, 0.600, 0.999, 1.499],
};
const RAIL_WINDOWS = {
    snooker: {
        frozen: [
            [[-2.49, 5.76], [-2.53, 4.46], [-2.58, 2.58], [-2.65, 1.73], [-2.69, -0.31]],
            [[-1.57, 5.76], [-1.63, 1.81], [-1.69, 0.69], [-1.78, -0.05], [-1.66, 1.39]],
            [[-1.00, 2.88], [-1.07, 0.65], [-1.14, -0.23], [-1.22, 0.49], [-1.02, 0.57]],
        ],
        off: [
            [[-4.76, 5.60], [-4.70, 5.39], [-4.62, 4.99], [-4.55, 4.44], [-4.43, 3.83]],
            [[-3.47, 2.70], [-3.44, 2.61], [-3.39, 2.41], [-3.40, 2.14], [-3.34, 1.90]],
            [[-2.24, 1.45], [-2.26, 1.37], [-2.27, 1.23], [-2.27, 1.07], [-2.01, 1.11]],
        ],
    },
    billiards: {
        frozen: [
            [[-5.76, 5.76], [-6.05, 6.05], [-6.84, 6.46], [-8.51, 2.53], [-9.23, 0.50]],
            [[-5.19, 5.76], [-5.27, 6.05], [-5.38, 2.92], [-5.43, 0.17], [-5.20, 1.39]],
            [[-3.19, 5.77], [-3.26, 3.26], [-3.31, 0.73], [-3.35, 0.49], [-3.15, 0.57]],
        ],
        off: [
            [[-5.80, 5.80], [-6.13, 6.13], [-7.00, 7.00], [-8.92, 7.34], [-11.79, 6.26]],
            [[-5.80, 5.43], [-6.12, 5.22], [-6.98, 4.82], [-8.55, 4.29], [-10.36, 3.75]],
            [[-5.79, 3.07], [-6.10, 2.94], [-6.62, 2.71], [-6.51, 2.44], [-6.15, 2.33]],
        ],
    },
    snooker12: {
        frozen: [
            [[-0.88, 5.41], [-1.01, 1.83], [-1.11, 1.06], [-1.22, 0.51], [-1.20, 1.79]],
            [[-0.64, 2.06], [-0.78, 0.44], [-0.90, 0.04], [-0.95, -0.54], [-0.80, 1.36]],
            [[-0.44, 0.91], [-0.57, -0.16], [-0.65, -0.23], [-0.72, 0.28], [-0.49, 0.84]],
            [[-0.33, 0.50], [-0.44, 0.11], [-0.52, 0.49], [-0.38, 0.58], [-0.32, 0.56]],
        ],
        off: [
            [[-2.49, 4.80], [-2.47, 4.63], [-2.44, 4.30], [-2.43, 3.88], [-2.41, 3.43]],
            [[-2.28, 2.24], [-2.27, 2.16], [-2.27, 1.98], [-2.28, 1.78], [-2.15, 1.67]],
            [[-1.61, 1.19], [-1.67, 1.09], [-1.66, 0.97], [-1.69, 0.85], [-1.44, 0.94]],
            [[-1.16, 0.73], [-1.23, 0.65], [-1.28, 0.55], [-1.14, 0.61], [-1.02, 0.61]],
        ],
    },
};

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
export function phi(x){
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
              - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
    return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** The pocket's window (metres either side of the aim point, at the pocket)
    for an object ball arriving `alphaDeg` off the pocket axis at `v` m/s
    from `D` metres: bilinear in angle and speed. A ball close to the pocket
    gets a wider window (its line can turn more before it misses the mouth);
    a long one slightly narrower. */
export function pocketWindow(mode, corner, alphaDeg, v, D){
    const rows = (WINDOWS[mode] || WINDOWS.snooker)[corner ? 'corner' : 'side'];
    const a = Math.abs(alphaDeg) / 5;
    const i = Math.min(rows.length - 1, Math.floor(a)), i2 = Math.min(rows.length - 1, i + 1);
    const fa = Math.min(1, a - i);
    let j = 0;
    while (j < SPEEDS.length - 2 && v > SPEEDS[j + 1]) j++;
    const fv = Math.max(0, Math.min(1, (v - SPEEDS[j]) / (SPEEDS[j + 1] - SPEEDS[j])));
    const cell = (r, c) => rows[r][c] || [0, 0];
    const lerp = (p, q, f) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    const at = r => lerp(cell(r, j), cell(r, j + 1), fv);
    let [lo, hi] = lerp(at(i), at(i2), fa);
    if (alphaDeg < 0) [lo, hi] = [-hi, -lo];
    const scale = D < 0.8 ? 1 + 0.6 * (0.8 - D) : Math.max(0.9, 1 - 0.08 * (D - 0.8));
    return { lo: lo * scale / 1000, hi: hi * scale / 1000 };
}

/** A rail pot's window (metres either side of the planned line, at the
    pocket; positive away from the cushion) for a ball `run` metres from the
    pocket point, `stand` metres off its cushion, struck at a cut of
    `cutDeg`: bilinear in run and cut (held at the table's ends), blended from
    frozen to off the cushion over RAIL_OFF. `searched`: the shadow search walks
    the aim onto the first line it finds that drops; when the planned line
    misses, that is just inside the window's nearer edge. */
export function railWindow(mode, run, cutDeg, stand = 0, searched = false){
    const runs = RAIL_RUNS[mode] || RAIL_RUNS.snooker;
    const table = RAIL_WINDOWS[mode] || RAIL_WINDOWS.snooker;
    const span = (list, x) => {
        let i = 0;
        while (i < list.length - 2 && x > list[i + 1]) i++;
        return [i, Math.max(0, Math.min(1, (x - list[i]) / (list[i + 1] - list[i])))];
    };
    const [i, fr] = span(runs, run), [j, fc] = span(RAIL_CUTS, cutDeg);
    const lerp = (p, q, f) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    const cell = rows => { const at = r => lerp(rows[r][j], rows[r][j + 1], fc); return lerp(at(i), at(i + 1), fr); };
    let [lo, hi] = lerp(cell(table.frozen), cell(table.off), Math.min(1, Math.max(0, stand) / RAIL_OFF));
    if (searched && (lo > 0 || hi < 0)){
        const edge = lo > 0 ? lo : hi;
        lo -= edge;
        hi -= edge;
    }
    return { lo: Math.tan(lo * DEG) * run, hi: Math.tan(hi * DEG) * run };
}

/** How far a tip landing off its mark sends the cue ball off line, per
    spin-pad unit of side, at side `x`. */
function squirtPerPad(x){
    const a = x * MAX_TIP, h = 0.01;
    return Math.abs(squirtAngle(a + h) - squirtAngle(a - h)) / (2 * h) * MAX_TIP;
}

/** σ (radians) of the cue ball's line for a stroke at `pace` (0-1 of full
    power) with side `x`, by the same error AIPlayer applies: aim error
    growing with pace, plus the squirt of the tip error. */
export function cueSigma(profile, pace, x = 0, errMult = 1){
    const aim = profile.aimErrDeg * errMult * (1 + PACE_ERR_GAIN * Math.min(1, pace)) * DEG;
    const tip = (profile.tipErr || 0) * squirtPerPad(x);
    return Math.hypot(aim, tip);
}

/** How far the object ball of `shot` travels to its pocket (m), banks
    included. */
export function objectRun(shot){
    const path = shot.objectPath;
    let run = 0;
    for (let k = 1; k < path.length; k++) run += Math.hypot(path[k].x - path[k - 1].x, path[k].z - path[k - 1].z);
    return run;
}

/** σ of how far off `profile`'s eye judges where to hit the object ball, as
    a share of the ball's width, for a pot whose object ball runs `run`
    metres: `eyeErr` per metre, as a far pocket is harder to line up. */
export function eyeShare(profile, run){
    return (profile.eyeErr || 0) * run;
}

/** σ (degrees) of how far off `profile` lines up an object ball `d` metres
    from the cue ball: `farErr` with the balls a metre apart, growing with
    the square of the distance (4× at 2 m, 9× at 3 m), as a far ball is
    harder to line up. On top of the stroke's own error, short and middle
    distances barely notice it and the far end of a snooker table does. */
export function farDeg(profile, d){
    return (profile.farErr || 0) * d * d;
}

/** Signed angle (°) of travel `u` off the pocket's axis, as
    AimAssist.pocketTarget measures it. */
function approachDeg(pocket, u){
    return Math.atan2(pocket.dir.x * u.z - pocket.dir.z * u.x,
                      pocket.dir.x * u.x + pocket.dir.z * u.z) / DEG;
}

/** The object ball's pace for a cut at `cutDeg` by a cue ball meeting it at
    `vC`, over a run of `run` metres: how far it would go on open cloth
    (it slides, then rolls out at 5/7) and its speed at the pocket. */
function objectPace(vC, cutDeg, run){
    const reach = stunRun(objectSpeed(vC, Math.cos(cutDeg * DEG)));
    return { reach, vArr: rollSpeedFor(Math.max(0, reach - run)) };
}

/**
 * The chance `profile` ({ aimErrDeg, powerErr, tipErr, eyeErr }) pots `shot` (an
 * AimAssist shot) played at `pace` (0-1) with tip (x, y) on a cue raised
 * `elev`; `searched` when the shadow search will refine its line. Returns
 * { p, pLine (goes in if it gets there), pReach, sigmaDeg (σ of the object
 * ball's line), vArr, margin, marginDeg }. The margin is the shot's own
 * tolerance, the same for any shooter: how far (metres) the cue ball can
 * arrive off the ghost ball and still pot it, and the aim error (°) that
 * puts it there (null for banks).
 */
export function potChance(shot, profile, { pace = shot.power || 0.3, x = 0, y = 0, elev = 0,
                                            mode = 'billiards', errMult = 1, searched = false,
                                            cushionDeg = BANK_SCATTER_PER_POWER * (profile.powerErr || 0),
                                            reliability = BANK_RELIABILITY[searched ? 'searched' : 'planned'] } = {}){
    const [Q, G] = shot.cuePath;
    const path = shot.objectPath;
    const C = path[0];
    const d = Math.hypot(G.x - Q.x, G.z - Q.z);
    const cosCut = Math.max(0.2, Math.cos(shot.cutDeg * DEG));
    const sigmaCue = profile.farErr ? Math.hypot(cueSigma(profile, pace, x, errMult), farDeg(profile, d) * DEG)
                                    : cueSigma(profile, pace, x, errMult);

    // The leg into the pocket and everything before it.
    const A = path[path.length - 2], P = path[path.length - 1];
    const leg = Math.hypot(P.x - A.x, P.z - A.z) || 1e-6;
    const run = objectRun(shot);
    const u = { x: (P.x - A.x) / leg, z: (P.z - A.z) / leg };

    // The eye's misjudged contact (eyeErr of the ball's width per metre to
    // the pocket) turns the object ball by that over cos cut, however close
    // the cue ball.
    const stroke = sigmaCue * (1 + d / (2 * R * cosCut));
    const sigmaOb = profile.eyeErr ? Math.hypot(stroke, eyeShare(profile, run) / cosCut) : stroke;

    const at = cueAt(pace * MAX_IMPULSE, { x, y, elev }, d);
    const vC = at ? at.v : (shot.vContact || 1);
    const { reach, vArr } = objectPace(vC, shot.cutDeg, run);

    // Getting there: a stroke off by e (powerErr) carries the ball (1 + e)²
    // as far, so a soft pot can die short of the pocket.
    const need = Math.sqrt(run / Math.max(reach, 1e-6)) - 1;
    const pReach = profile.powerErr ? phi(-need / profile.powerErr) : (need <= 0 ? 1 : 0);

    // Going in: the line's spread at the pocket against its window. A bank's
    // error grows over both legs (a mirror keeps the angle), the cushion adds
    // its own scatter to the rebound, and the bank solver's line is itself
    // only so good.
    // A rail pot runs along its cushion into the jaw, so it has a window of
    // its own; any other pot meets the pocket at its approach angle.
    const w = shot.rail ? railWindow(mode, leg, shot.cutDeg, shot.stand || 0, searched)
        : pocketWindow(mode, shot.pocket.corner, approachDeg(shot.pocket, u), Math.max(0.05, vArr), leg);
    const bank = !!shot.bank;
    const sigma = Math.hypot(sigmaOb * run, bank ? cushionDeg * DEG * leg : 0);
    const pLine = sigma < 1e-9 ? (w.hi > 0 && w.lo < 0 ? 1 : 0) : phi(w.hi / sigma) - phi(w.lo / sigma);
    const p = Math.max(0, Math.min(1, pLine)) * pReach * (bank ? reliability : 1);
    // A cue ball arriving e off the ghost ball turns the object ball's line
    // by (e / d)(1 + d / (2R·cos cut)), so the window's nearer edge allows:
    const margin = bank ? null
        : Math.max(0, Math.min(-w.lo, w.hi)) / run * d / (1 + d / (2 * R * cosCut));
    return { p, pLine, pReach, sigmaDeg: sigmaOb / DEG, vArr, margin,
             marginDeg: margin === null ? null : margin / d / DEG };
}

/** The error a leave is judged with: a solid player's, not the shooter's
    own. With a near-perfect stroke every open shot reads as a certainty,
    which can't tell a short straight-in from a long thin cut; judging with
    some margin keeps the cue ball in the easy part of the next ball's zone
    (behind it, near its line to the pocket, not too far away). Also the
    opponent a safety is judged against. */
export const LEAVE_JUDGE = { aimErrDeg: 0.15, powerErr: 0.05, tipErr: 0.04 };

// A position is worth its best shot plus less for the next ones (several
// decent options beat one: Smith's PickPocket weights them 1, 0.33, 0.15).
const OPTION_WEIGHTS = [1, 0.33, 0.15];

/**
 * What the table offers from cue-ball spot `cue` ({x, z}) on `balls`: each
 * ball's best pot chance (judged with LEAVE_JUDGE at its natural pace, and
 * less when the cue ball is awkward to cue from there), best first, and
 * their weighted sum `value`. Direct and rail pots only: a leave that offers
 * nothing but a bank is a lost position (and banks cost most of the time).
 * The caller puts the cue ball's mesh there and marks potted balls fallen.
 * Returns { value, best } (best = the top shot).
 */
export function leaveValue(game, balls, cue, judge = LEAVE_JUDGE){
    const chances = [];
    let best = null;
    for (const ball of balls){
        if (ball.fallen) continue;
        const top = ballChance(game, ball, cue, judge);
        if (top){
            chances.push(top.p);
            if (!best || top.p > best.p) best = top;
        }
    }
    chances.sort((a, b) => b - a);
    let value = 0;
    chances.slice(0, OPTION_WEIGHTS.length).forEach((p, i) => { value += OPTION_WEIGHTS[i] * p; });
    return { value, best };
}

/** One ball's best pot from cue-ball spot `cue`, as leaveValue counts it:
    direct and rail pots judged with `judge` at their natural pace, less when
    the cue ball is awkward to cue from there. The caller puts the cue ball's
    mesh there. Returns { shot, p } or null when the ball has no pot. */
export function ballChance(game, ball, cue, judge = LEAVE_JUDGE){
    const assist = game.gameState.aimAssist;
    const mode = game.mode;
    let top = null;
    for (const shot of assist.candidates([ball], false, undefined, false)){
        const st = playableStroke(game, cue, shot.aimDir, 0, 0, 0);
        const p = potChance(shot, judge, { pace: shot.power, y: st.y, elev: st.elev, mode }).p
                * strokeComfort(game, cue, shot.aimDir);
        if (!top || p > top.p) top = { shot, p };
    }
    return top;
}

// What making a pot is worth against the position it leaves (a made ball
// plus the chances that follow).
const LEAVE_WEIGHT = 1;

/** A pot's worth: its pot chance times the ball plus what the leave offers. */
export function shotValue(p, leave){
    return p * (1 + LEAVE_WEIGHT * leave);
}

// What potting the game ball is worth, against any leave.
export const WIN_VALUE = 3;

/** What `safety` (a ShotAdvisor safety) leaves the opponent: their best pot
    chance on `opponents`, judged with `judge`, with both balls where the
    safety sends them (put back afterwards). Returns { p, shot }. */
export function safetyLeft(game, safety, opponents, judge = LEAVE_JUDGE){
    const cue = game.cueball;
    const savedCue = cue.mesh.position.clone();
    const savedBall = safety.ball.mesh.position.clone();
    cue.mesh.position.set(safety.cueRest.x, Ball.RADIUS, safety.cueRest.z);
    safety.ball.mesh.position.set(safety.objRest.x, Ball.RADIUS, safety.objRest.z);
    const left = leaveValue(game, opponents, safety.cueRest, judge);
    cue.mesh.position.copy(savedCue);
    safety.ball.mesh.position.copy(savedBall);
    return left.best ? { p: left.best.p, shot: left.best.shot } : { p: 0, shot: null };
}
