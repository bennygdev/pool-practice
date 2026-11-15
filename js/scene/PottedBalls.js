import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';
import { GRAVITY, onTableChange } from '../physics/tuning.js';
import { pocketBag } from './TableModel.js';

// Potted balls, shown where they ended up: each drops from where it went
// down into its pocket's cup or net and comes to rest on the bottom or on
// the balls already there, until it is taken out for play again. Display
// only: the physics, the rules and the shadow simulation never see it.

let R, TOP;    // TOP: a resting ball stays just under the cloth
onTableChange(() => {
    R = Ball.RADIUS;
    TOP = -R - 0.002;
});
const SETTLE_TIME = 0.15;  // s, for the pile to close up when a ball leaves

/** Whether a ball centred d off the bag's axis at height y clears the bag,
    slice by slice through the ball. */
function clears(bag, d, y){
    if (y - R < bag.floor) return false;
    for (let k = -1; k <= 1.0001; k += 0.125){
        if (d + R * Math.sqrt(Math.max(0, 1 - k * k)) > bag.radiusAt(y + R * k) - 0.0005) return false;
    }
    return true;
}

/** A pocket's bag as a surface of revolution round the hole's axis: its
    inner radius at height h (0 at the cloth, negative down), its floor, and
    for each distance off the axis (1.5 mm steps) the lowest height a ball
    clears it there. The bag bulges, so that is a scan up from the floor. */
function bagShape(pocket, profile){
    const r = pocket.holeRadius;
    const floor = profile[profile.length - 1][1];
    const radiusAt = h => {
        if (h >= 0) return r;
        if (h < floor) return 0;
        for (let i = 0; i + 1 < profile.length; i++){
            const [s0, y0] = profile[i], [s1, y1] = profile[i + 1];
            if (h <= y0 && h >= y1) return r * (y0 === y1 ? s0 : s0 + (s1 - s0) * (h - y0) / (y1 - y0));
        }
        return 0;
    };
    const bag = { c: pocket.holeCentre, radiusAt, floor, lows: [] };
    const reach = Math.max(...profile.map(([s]) => s)) * r - R;
    for (let d = 0; d <= reach; d += 0.0015){
        for (let y = floor + R; y <= TOP; y += 0.001){
            if (clears(bag, d, y)){ bag.lows.push([d, y]); break; }
        }
    }
    return bag;
}

/** Where the next ball comes to rest in `bag` among `others` (resting
    spots { x, y, z }): the lowest spot that clears the bag and sits on top
    of any ball it overlaps. Starts its sweep at `turn` so piles differ. */
function restingSpot(bag, others, turn){
    let best = null;
    for (const [d, low] of bag.lows){
        const steps = d === 0 ? 1 : 48;
        for (let a = 0; a < steps; a++){
            const th = turn + a * 2 * Math.PI / steps;
            const x = bag.c.x + d * Math.cos(th), z = bag.c.z + d * Math.sin(th);
            let y = low;
            for (const o of others){
                const e2 = (o.x - x) ** 2 + (o.z - z) ** 2;
                if (e2 < 4 * R * R) y = Math.max(y, o.y + Math.sqrt(4 * R * R - e2) + 0.0002);
            }
            if (y > TOP || (best && y >= best.y - 1e-6)) continue;
            // Lifted onto another ball, it may now meet the bag's overhang.
            if (y > low && !clears(bag, d, y)) continue;
            best = { x, y, z };
        }
    }
    return best;
}

/** Height and drop speed of a fall from y0 at vy0 after t seconds. */
function fall(y0, vy0, t){
    return { y: y0 + vy0 * t - 0.5 * GRAVITY * t * t, vy: vy0 - GRAVITY * t };
}

export class PottedBalls {
    constructor(game){
        this.game = game;
        // pocket index → potted balls in the order they went down
        this.piles = new Map();
        // ball → { pocket, spot, motion }
        this.entries = new Map();
        this.bags = new Map();     // `${mode}:${pocket}` → bag shape
        this.tmpQ = new THREE.Quaternion();
        this.tmpV = new THREE.Vector3();
    }

    bag(i){
        const key = `${this.game.mode}:${i}`;
        if (!this.bags.has(key)){
            this.bags.set(key, bagShape(this.game.table.layout.pockets[i], pocketBag(this.game.mode)));
        }
        return this.bags.get(key);
    }

    /** A ball just went down: drop it into the nearest pocket. `from` is its
        state as it went: position p, velocity v and spin w. Returns false if
        that pocket is full (the ball is then just hidden). */
    add(ball, from){
        const pockets = this.game.table.layout.pockets;
        let pocket = 0, best = Infinity;
        pockets.forEach((p, i) => {
            const d = Math.hypot(p.holeCentre.x - from.p.x, p.holeCentre.z - from.p.z);
            if (d < best){ best = d; pocket = i; }
        });
        const pile = this.piles.get(pocket) || [];
        const spot = restingSpot(this.bag(pocket), pile.map(b => this.entries.get(b).spot), ball.id * 2.399);
        if (!spot) return false;

        pile.push(ball);
        this.piles.set(pocket, pile);
        const lands = pile.length > 1;
        this.entries.set(ball, { pocket, spot, motion: this.dropMotion(from, spot, lands) });
        ball.mesh.visible = true;
        return true;
    }

    /** The ball is back in play (racked, placed, respotted) or off the
        table: stop showing it in its pocket and let the rest settle. */
    remove(ball){
        const entry = this.entries.get(ball);
        if (!entry) return;
        this.entries.delete(ball);
        const pile = this.piles.get(entry.pocket).filter(b => b !== ball);
        this.piles.set(entry.pocket, pile);
        this.repile(entry.pocket, true);
    }

    /** Re-stack a pocket's balls in their potting order, easing them to their
        new spots (or jumping there, after a table change). */
    repile(i, ease){
        const bag = this.bag(i), spots = [];
        for (const b of this.piles.get(i) || []){
            const entry = this.entries.get(b);
            const spot = restingSpot(bag, spots, b.id * 2.399);
            if (!spot){
                // No room in the new shape: just hide it.
                b.mesh.visible = false;
                continue;
            }
            spots.push(spot);
            const moved = Math.hypot(spot.x - entry.spot.x, spot.y - entry.spot.y, spot.z - entry.spot.z) > 1e-4;
            entry.spot = spot;
            if (!moved) continue;
            if (ease && !entry.motion){
                const p = b.mesh.position;
                entry.motion = { kind: 'settle', t: 0, from: { x: p.x, y: p.y, z: p.z } };
            } else if (!ease){
                entry.motion = null;
                b.mesh.position.set(spot.x, spot.y, spot.z);
            }
        }
    }

    /** The ball set is being replaced: drop every potted ball. */
    clear(){
        this.piles.clear();
        this.entries.clear();
    }

    /** The table switched mode: same pockets, new bags. */
    relayout(){
        for (const i of this.piles.keys()) this.repile(i, false);
    }

    /** A fall from the drop point: down under gravity from its own downward
        speed, across along a curve that leaves at the ball's own pace and
        arrives at the spot, then a small bounce. The ball keeps turning with
        its own spin, slowing to rest. */
    dropMotion(from, spot, lands){
        const y0 = Math.min(from.p.y, -R), vy0 = Math.min(0, from.v.y);
        // Time to fall to the spot: y0 + vy0·t - g t²/2 = spot.y.
        const drop = Math.max(0, y0 - spot.y);
        const T = Math.max(0.06, (vy0 + Math.sqrt(vy0 * vy0 + 2 * GRAVITY * drop)) / GRAVITY);
        // Leave at the ball's own pace, but not so fast the curve overshoots
        // the bag.
        const vh = Math.hypot(from.v.x, from.v.z), cap = Math.min(1, 0.6 / Math.max(vh, 1e-6));
        const impact = Math.abs(fall(y0, vy0, T).vy);
        return {
            kind: 'drop', t: 0, T,
            p0: { x: from.p.x, z: from.p.z }, y0, vy0,
            v0: { x: from.v.x * cap * T, z: from.v.z * cap * T },
            w: new THREE.Vector3(from.w.x, from.w.y, from.w.z),
            bounce: Math.min(0.006, impact * impact / (2 * GRAVITY) * 0.04),
            lands, impact,
        };
    }

    update(dt){
        if (!this.entries.size) return;
        for (const [ball, entry] of this.entries){
            const m = entry.motion;
            if (!m) continue;
            const pos = ball.mesh.position, s = entry.spot;
            m.t += dt;
            if (m.kind === 'settle'){
                const u = Math.min(1, m.t / SETTLE_TIME), k = u * u * (3 - 2 * u);
                pos.set(m.from.x + (s.x - m.from.x) * k, m.from.y + (s.y - m.from.y) * k, m.from.z + (s.z - m.from.z) * k);
                if (u >= 1) entry.motion = null;
                continue;
            }
            // Drop: Hermite across, gravity down, then the bounce.
            const u = Math.min(1, m.t / m.T);
            const h00 = 2 * u ** 3 - 3 * u * u + 1, h10 = u ** 3 - 2 * u * u + u, h01 = -2 * u ** 3 + 3 * u * u;
            const x = h00 * m.p0.x + h10 * m.v0.x + h01 * s.x;
            const z = h00 * m.p0.z + h10 * m.v0.z + h01 * s.z;
            let y;
            if (u < 1){
                y = Math.max(s.y, fall(m.y0, m.vy0, m.t).y);
            } else {
                // One small hop after landing, then rest.
                const hop = Math.sqrt(8 * m.bounce / GRAVITY);
                const tb = m.t - m.T;
                if (!m.landed){
                    m.landed = true;
                    if (m.lands && this.game.sound && !this.game.simEvents){
                        this.game.sound.collision('ball', m.impact * 0.4, `pot-${ball.id}`);
                    }
                }
                y = s.y + (tb < hop ? Math.max(0, m.bounce * 4 * (tb / hop) * (1 - tb / hop)) : 0);
                if (tb >= hop) entry.motion = null;
            }
            pos.set(x, y, z);

            // Keep turning with the spin it went down with, fading out.
            const fade = Math.max(0, 1 - m.t / (m.T + 0.15));
            const w = m.w.length() * fade;
            if (w > 1e-3){
                this.tmpV.copy(m.w).normalize();
                this.tmpQ.setFromAxisAngle(this.tmpV, w * dt);
                ball.mesh.quaternion.premultiply(this.tmpQ);
            }
        }
    }
}
