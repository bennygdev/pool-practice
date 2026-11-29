import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { simulateShot } from '../physics/ShadowSim.js';
import { MAX_IMPULSE, POT_SPARE, RAIL_X, RAIL_Z, TABLES, onTableChange } from '../physics/tuning.js';
import { throwDeg } from '../physics/Cloth.js';
import { stunSpeedFor, contactFor, strengthFor } from '../physics/ClothPath.js';
import { evaluateBank, bankLine, bankMargins } from './BankShots.js';
import { ballName } from '../match/SnookerSpec.js';

let D; // ball diameter
// How far off the rail a ball still counts as a rail ball: 55 mm with pool
// balls, the same share of the ball on the snooker table.
let RAIL_STANDOFF;
onTableChange(() => {
    D = Ball.RADIUS * 2;
    RAIL_STANDOFF = 0.055 * (Ball.RADIUS / TABLES.snooker.ballRadius);
});
// The A key's pace: a natural stroke, with the object ball rolling on well
// past the pocket, firmer on billiards' wide pockets. The snooker table's
// pockets take Heyball's pace: its window hardly narrows from 0.3 to
// 1.5 m/s at the pocket (ShotOdds), and 2 m to spare arrives at about
// 0.7 m/s. The AI, coach and position search keep POT_SPARE as their base
// pace.
const HINT_SPARE = { snooker: 2, billiards: 3, snooker12: 2 };
// Extra contact pace for along-the-rail pots. Measured live on a ball frozen
// on the rail (test lab, pro error, three tables): the cut throws it into the
// cushion and the cue ball often meets the cushion first, so it reaches the
// mouth at 0.5-0.9 of a free ball's speed. At this pace pro made 93-100% of
// every layout and none stopped short; at the plain pace 40° cuts dropped to
// about half.
const RAIL_PACE = 1.2;

// Rail pots (evaluateRailShot) on the pool tables: the ball at least
// `minRun` from the pocket along its rail, and a long-rail run starting
// `middle` clear of the middle pocket. On the snooker table the middle
// clearance is the banks' (BankShots.bankMargins, from the pocket layout) and
// the run scales with the ball: its corner takes about the same share of a
// ball (straight in, ±28.7 mm against Heyball's ±31.7 mm, 0.91; the ball is
// 0.92).
const RAIL_POOL = { minRun: 0.12, middle: 0.12 };

/** The rail-pot sizes for table `mode`. */
export function railSizes(mode){
    if (!Table.isSnooker(mode)) return RAIL_POOL;
    const k = TABLES[mode].ballRadius / TABLES.snooker.ballRadius;
    return { minRun: RAIL_POOL.minRun * k, middle: bankMargins(mode).middle };
}

/* Each table's pockets, measured in-engine with test/odds.browser.js by
   rolling a ball into them from 0.8 m at 0.3-2.5 m/s:
   - limits: the widest approach (degrees off the pocket's axis) offered as
     a pot: past it the pocket rattles or its window is too narrow to count
     on.
   - shift: where the accepting band sits at the pocket, in mm per degree
     of approach, corners and middles (side pockets), the middles' shift
     capped at sideMax mm. The aim point goes there (pocketTarget). */
const POCKET_AIM = {
    snooker:   { limits: { corner: 35, side: 30 }, shift: { corner: 1.35, side: 1, sideMax: 15 } },
    billiards: { limits: { corner: 42, side: 35 }, shift: { corner: 1.35, side: 1, sideMax: 15 } },
    // Snooker: the band moves 1.07 mm/° in the corners and 0.8 mm/° in the
    // middles with no cap up to 35° (the middles' facings close in 10°,
    // Pockets.js), so the aim follows it and the windows stay centred. The
    // aim line itself drops into the corners at every angle a ball 0.8 m
    // out can come from (to 44°) and into the middles to 46°; at 40° the
    // narrow side of the window is 6-11 mm, where Heyball's limits leave
    // 4-11 mm.
    snooker12: { limits: { corner: 40, side: 40 }, shift: { corner: 1.07, side: 0.8, sideMax: Infinity } },
};

/** A snooker pocket's name as players say it: top or bottom (the baulk
    end), left or right seen from the baulk end, or a middle pocket. */
export function snookerPocketName(p){
    const side = p.sz > 0 ? 'right' : 'left';
    return p.corner ? `${p.sx > 0 ? 'top' : 'bottom'} ${side} pocket` : `${side} middle pocket`;
}

/** Cue speed at object-ball contact for a pot: enough that the object ball
    reaches the pocket dOb away with `spare` metres of roll past it, through
    a cut of cosine `cut`. */
function contactSpeed(dOb, cut, spare = POT_SPARE){
    return contactFor(stunSpeedFor(dOb + spare), cut);
}

/**
 * Finds the best pot from the current position with ghost-ball geometry,
 * falling back to rail shots and one-cushion banks (BankShots), and checks
 * the A key's pick on the table's own physics. ShotLines draws the result.
 */
class AimAssist {
    constructor(game){
        this.game = game;

        // dir = unit vector pointing from the table into the pocket mouth.
        // A shot is only makeable if the object ball approaches roughly
        // along dir; how roughly depends on the mode's pocket size. Positions
        // and names come from the table in setMode.
        this.pockets = [
            { sx: -1, sz: -1, corner: true },
            { sx:  1, sz: -1, corner: true },
            { sx: -1, sz:  1, corner: true },
            { sx:  1, sz:  1, corner: true },
            { sx:  0, sz: -1, corner: false },
            { sx:  0, sz:  1, corner: false },
        ];

        this.setMode(game.mode || 'snooker');
        // Bank lines (BankShots.bankLine) remembered by ball, pocket and
        // cushion while only the cue ball moves (fixedBalls), else null.
        this.bankLines = null;
        // The bank lines the AI worked out ahead while it stepped up to the
        // table (BankLineCache), set only while the AI plans, else null.
        this.bankCache = null;
    }

    /** Run `fn` (and return what it returns) while a search moves only the
        cue ball, such as a ball-in-hand spot search: each bank's line off
        its cushion, which doesn't depend on the cue ball, is then worked out
        once instead of again for every spot. `fn` must leave every other
        ball where it is (a banked ball found moved is worked out afresh, but
        a ball that would block its line is not checked again). A search
        worked through over several frames passes its own `memo` (a Map) to
        every step, so the lines are worked out once for the whole search,
        not again each frame. Inside another fixedBalls call, that call's
        memo is used. */
    fixedBalls(fn, memo = null){
        if (this.bankLines) return fn();
        this.bankLines = memo || new Map();
        try { return fn(); }
        finally { this.bankLines = null; }
    }

    /** Bank line `ci` (cushion) of `ball` into pocket `pi`: remembered
        inside fixedBalls while the ball stays where it was. `ahead` is the
        lines a BankLineCache holds for the table as it stands (its
        linesFor()): read from there, or worked out and kept there. */
    bankLineFor(ball, pi, ci, ahead = null){
        const memo = this.bankLines, pocket = this.pockets[pi], cushion = this.cushions[ci];
        if (!memo && !ahead) return bankLine(this, ball, pocket, cushion);
        const key = (ball.id * this.pockets.length + pi) * this.cushions.length + ci;
        const x = ball.mesh.position.x, z = ball.mesh.position.z;
        const was = memo && memo.get(key);
        if (was && was.x === x && was.z === z) return was.line;
        let line = ahead ? ahead.get(key) : undefined;
        if (line === undefined){
            line = bankLine(this, ball, pocket, cushion);
            if (ahead) ahead.set(key, line);
        }
        if (memo) memo.set(key, { x, z, line });
        return line;
    }

    /** Place the pockets for the mode's layout and set the acceptable
        approach-angle window for each pocket type. Snooker jaws are tight;
        billiards pockets take much wider approaches. */
    setMode(mode){
        // Ball-centre lines where a ball meets each cushion, with the normal
        // pointing back into the table.
        this.cushions = [
            { axis: 'z', v:  RAIL_Z, n: { x: 0, z: -1 } },
            { axis: 'z', v: -RAIL_Z, n: { x: 0, z:  1 } },
            { axis: 'x', v:  RAIL_X, n: { x: -1, z: 0 } },
            { axis: 'x', v: -RAIL_X, n: { x:  1, z: 0 } },
        ];

        const layout = Table.layout(mode);
        for (const pocket of this.pockets){
            const p = layout.pockets.find(q => q.sx === pocket.sx && q.sz === pocket.sz);
            pocket.x = p.hole.x;
            pocket.z = p.hole.z;
            pocket.dir = { x: p.axis.x, z: p.axis.z };
        }

        const deg = a => Math.cos(a * Math.PI / 180);
        const aim = POCKET_AIM[mode] || POCKET_AIM.snooker;
        this.shift = aim.shift;
        this.rail = railSizes(mode);
        const snooker = Table.isSnooker(mode);

        for (const pocket of this.pockets){
            pocket.minApproach = deg(pocket.corner ? aim.limits.corner : aim.limits.side);
            pocket.name = snooker ? snookerPocketName(pocket) : pocket.corner ? 'corner pocket' : 'side pocket';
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

    /** sweepBlocked for the cue ball's own line from Q: a ball in the way,
        or, with the cue ball in a pocket mouth, the pocket's jaw. */
    cueBlocked(Q, dir, maxT, exclude){
        return this.sweepBlocked(Q, dir, maxT, exclude) || Table.jawInTheWay(this.game.mode, Q, dir, maxT);
    }

    /** Effective aim point inside a pocket for an approach from C. Aiming at
        the hole centre only works dead on the pocket line: the jaw wedges
        block it for off-line approaches. Mapped in-engine: the accepting band
        shifts ~1.35 mm/degree of approach offset for corners, ~1 mm/degree
        (saturating at ±15 mm) for middles, on both pool tables; on the
        snooker table 1.07 and 0.8 mm/degree (POCKET_AIM). */
    pocketTarget(pocket, C){
        const shift = this.shift;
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
                ? shift.corner * alphaDeg
                : Math.max(-shift.sideMax, Math.min(shift.sideMax, shift.side * alphaDeg))) / 1000;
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

    /** Pot for a ball on or near a cushion, rolled along the rail into the
        adjacent corner. These drop when they hug the rail into the jaw: the
        jaws lead a ball rubbing the cushion into the hole, while one that
        drifts off it meets the far jaw. The rail forgives thin contact, so the
        cut limit is relaxed. How far a cut throws a ball pressed against the
        cushion off its line is in its pot chance (ShotOdds.railWindow,
        measured on the table's physics): no frozen rail cut out to 65° is
        unmakeable there, so none is ruled out here. `stand` is how far the
        ball sits off its cushion. */
    evaluateRailShot(ball, pocket, cue){
        if (!pocket.corner) return null;
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const sx = Math.sign(pocket.x), sz = Math.sign(pocket.z);
        const mouths = Table.mouths(this.game.mode);
        const rail = this.rail;

        // The two rails meeting at this corner. The target is where the jaw
        // leaves the rail, a few mm into the cushion, so the ball rubs along
        // the cushion into the pocket rather than drifting off it.
        const INTO = 0.005;
        const candidates = [];
        // long rail (z = ±RAIL_Z), running along x
        const longStand = Math.abs(C.z - sz * RAIL_Z);
        if (longStand < RAIL_STANDOFF && (pocket.x - C.x) * sx > rail.minRun){
            // A hug-line run must not cross the middle pocket mouth
            const nearX = Math.min(Math.abs(C.x), Math.abs(pocket.x));
            if (!(C.x * pocket.x < 0 || nearX < rail.middle)){
                candidates.push({ x: sx * mouths.corner, z: sz * (RAIL_Z + INTO), stand: longStand });
            }
        }
        // short rail (x = ±RAIL_X), running along z
        const shortStand = Math.abs(C.x - sx * RAIL_X);
        if (shortStand < RAIL_STANDOFF && (pocket.z - C.z) * sz > rail.minRun){
            candidates.push({ x: sx * (RAIL_X + INTO), z: sz * mouths.short, stand: shortStand });
        }

        let best = null;
        for (const T of candidates){
            let ux = T.x - C.x, uz = T.z - C.z;
            const dOb = Math.hypot(ux, uz);
            if (dOb < 1e-6) continue;
            ux /= dOb; uz /= dOb;

            // Thinner than ~75° can't carry enough pace even at full power
            const res = this.evaluateDirectLike(ball, { x: ux, z: uz }, cue, dOb, 0.25);
            if (!res) continue;
            if (this.sweepBlocked(C, { x: ux, z: uz }, dOb - 0.02, [cue, ball])) continue;

            const shot = {
                ball, pocket,
                bank: false, rail: true, target: { x: T.x, z: T.z }, stand: T.stand,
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
        const phi = -side * throwDeg(cutDeg, vContact) * Math.PI / 180;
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
        if (this.cueBlocked(Q, { x: ax, z: az }, distQG, [cue, ball])) return null;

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
        there is no direct pot, never with `fallback` off). Each comes with
        its power and label, the power for `spare` metres of roll past the
        pocket. */
    candidates(balls, banks = false, spare = POT_SPARE, fallback = true){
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
        if (banks || (fallback && !direct.length)){
            // The lines the AI worked out ahead, if this is still their table.
            const ahead = this.bankCache ? this.bankCache.linesFor() : null;
            for (const ball of live){
                for (let pi = 0; pi < this.pockets.length; pi++){
                    for (let ci = 0; ci < this.cushions.length; ci++){
                        const c = evaluateBank(this, ball, this.pockets[pi], this.cushions[ci], cue,
                                               this.bankLineFor(ball, pi, ci, ahead));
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
        const q = best.cuePath[0], g = best.cuePath[1];
        const dCue = Math.hypot(g.x - q.x, g.z - q.z);
        // Banks carry a rail-inflated pace budget; direct pots just use the
        // object ball's run.
        const dOb = Math.max(0.1, best.paceRun !== undefined ? best.paceRun : best.travel - dCue);
        const vCue = contactSpeed(dOb, best.cut); // same pace the aim assumed
        // The stroke that brings the cue ball there at that pace with the tip
        // where the pad has it (an off-centre hit leaves slower, draw wears
        // off on the way). Kept for the coach and position search, which try
        // other tips at the same contact. A rail ball is driven a little into
        // the cushion and loses that part of its pace on the rubber. A firmer
        // `spare` only raises the suggested power; a bank keeps the pace its
        // line was solved for.
        const rail = best.rail ? RAIL_PACE : 1;
        best.vContact = vCue * rail;
        best.dCue = dCue;
        const v = spare === POT_SPARE || best.bank ? best.vContact
                : contactSpeed(dOb, best.cut, spare) * rail;
        const power = strengthFor(v, this.game.cueball.spin, dCue) / MAX_IMPULSE;
        // Cap the suggested power: hard shots rattle out of tight pockets.
        // Banks are allowed more; the cushion bleeds the excess.
        best.power = Math.min(best.bank ? 1.0 : 0.85, power);
        best.label = `${this.ballLabel(best.ball.id)} → ${best.pocket.name}${best.bank ? ' (bank)' : ''}${best.rail ? ' (along the rail)' : ''}`;
        return best;
    }

    /** A ball as a shot label names it: "3 ball" on the pool tables, "Red",
        "Yellow" ... on the snooker table. */
    ballLabel(id){
        if (!this.game.onSnooker) return `${id} ball`;
        const name = ballName(id);
        return name[0].toUpperCase() + name.slice(1);
    }

    /** The A key's shot: the best pot, checked on the table's physics. If
        targetBall is given, only shots on that ball. `natural`: suggest the
        A key's natural pace rather than the base pace. */
    recommend(targetBall, natural = false){
        const balls = targetBall ? [targetBall] : this.game.balls;
        const spare = natural ? HINT_SPARE[this.game.mode] || POT_SPARE : POT_SPARE;
        const list = this.candidates(balls, true, spare);
        if (!list.length) return null;

        // The best pot the table's own physics confirms: the top candidate
        // gets the most tries, the next few a quick check each. If none
        // drops, the top one as estimated.
        return list.slice(0, 4).find((shot, i) => this.verify(shot, i ? 3 : 6)) || list[0];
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
}

export { AimAssist };
