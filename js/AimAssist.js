import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';

const D = Ball.RADIUS * 2; // ball diameter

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
        const limits = mode === 'billiards'
            ? { corner: deg(50), side: deg(40) }
            : { corner: deg(35), side: deg(30) };

        for (const pocket of this.pockets){
            pocket.minApproach = pocket.corner ? limits.corner : limits.side;
        }
    }

    /** True if a ball of diameter D swept from `from` along `dir` (unit 2D)
        hits any ball (other than those in `exclude`) before travelling maxT. */
    sweepBlocked(from, dir, maxT, exclude){
        for (const ball of this.game.balls){
            if (ball.fallen || exclude.includes(ball)) continue;
            const wx = ball.mesh.position.x - from.x;
            const wz = ball.mesh.position.z - from.z;
            const proj = wx * dir.x + wz * dir.z;
            if (proj <= 0) continue;
            const perpSq = wx * wx + wz * wz - proj * proj;
            if (perpSq >= D * D) continue;
            const t = proj - Math.sqrt(D * D - perpSq);
            if (t < maxT - 1e-4) return true;
        }
        return false;
    }

    evaluateDirect(ball, pocket, cue){
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const P = { x: pocket.x, z: pocket.z };

        let ux = P.x - C.x, uz = P.z - C.z;
        const distCP = Math.hypot(ux, uz);
        if (distCP < 1e-6) return null;
        ux /= distCP; uz /= distCP;

        // The ball must enter the pocket mouth, not skim along the jaws
        const approach = ux * pocket.dir.x + uz * pocket.dir.z;
        if (approach < pocket.minApproach) return null;

        // Ghost ball position: one diameter behind the object ball
        const G = { x: C.x - ux * D, z: C.z - uz * D };

        let ax = G.x - Q.x, az = G.z - Q.z;
        const distQG = Math.hypot(ax, az);
        if (distQG < 1e-3) return null;
        ax /= distQG; az /= distQG;

        // Cut angle: the cue ball can only push the object ball forward
        const cut = ax * ux + az * uz;
        if (cut < 0.15) return null; // steeper than ~81 degrees: not makeable

        // Cue ball path must be clear, object ball path must be clear
        if (this.sweepBlocked(Q, { x: ax, z: az }, distQG, [cue, ball])) return null;
        if (this.sweepBlocked(C, { x: ux, z: uz }, distCP - 0.02, [cue, ball])) return null;

        return {
            ball, pocket,
            bank: false,
            aimDir: { x: ax, z: az },
            cut,
            travel: distQG + distCP,
            score: approach * cut * cut / (1 + distQG + distCP),
            cuePath: [Q, G],
            objectPath: [C, P],
        };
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

        const result = this.evaluateDirectLike(ball, { x: ux, z: uz }, cue);
        if (!result) return null;

        // Both legs of the object ball's journey must be clear
        if (this.sweepBlocked(C, { x: ux, z: uz }, tC, [cue, ball])) return null;
        let vx = P.x - H.x, vz = P.z - H.z;
        const distHP = Math.hypot(vx, vz);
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
            score: 0.2 * approach * result.cut * result.cut / (1 + result.distQG + tC + distHP),
            cuePath: [result.Q, result.G],
            objectPath: [C, H, P],
        };
    }

    /** Shared ghost/cut/clearance math for a desired object-ball direction. */
    evaluateDirectLike(ball, u, cue){
        const Q = { x: cue.mesh.position.x, z: cue.mesh.position.z };
        const C = { x: ball.mesh.position.x, z: ball.mesh.position.z };
        const G = { x: C.x - u.x * D, z: C.z - u.z * D };

        let ax = G.x - Q.x, az = G.z - Q.z;
        const distQG = Math.hypot(ax, az);
        if (distQG < 1e-3) return null;
        ax /= distQG; az /= distQG;

        const cut = ax * u.x + az * u.z;
        if (cut < 0.15) return null;
        if (this.sweepBlocked(Q, { x: ax, z: az }, distQG, [cue, ball])) return null;

        return { aimDir: { x: ax, z: az }, cut, distQG, Q, G };
    }

    /** Compute the best shot, draw its path on the table, and return it.
        If targetBall is given, only consider shots on that ball. */
    recommend(targetBall){
        this.clear();

        const cue = this.game.cueball;
        const balls = targetBall
            ? [targetBall]
            : this.game.balls.filter(b => b !== cue && !b.fallen);

        let best = null;
        for (const ball of balls){
            for (const pocket of this.pockets){
                const c = this.evaluateDirect(ball, pocket, cue);
                if (c && (!best || c.score > best.score)) best = c;
            }
        }

        if (!best){
            for (const ball of balls){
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
        const dOb = Math.max(0.1, best.travel - dCue);
        const A = 0.65;                      // v² eaten per metre of roll at pot pace
        const vOb = Math.sqrt(A * (dOb + 0.4));
        const vCue = vOb / (0.69 * Math.max(0.3, best.cut));
        const vLaunch = Math.sqrt(vCue * vCue + A * dCue) / 0.6;
        // Cap the suggested power: hard shots rattle out of tight pockets.
        // 1.5 is the max shot impulse (see StrengthBar).
        best.power = Math.min(0.85, vLaunch * Ball.MASS / 1.5);
        best.label = `${best.ball.id} ball → ${best.pocket.name}${best.bank ? ' (bank)' : ''}`;

        this.drawShot(best);

        return best;
    }

    drawShot(shot){
        this.addLine(shot.cuePath, 0xffffff);
        this.addLine(shot.objectPath, 0x00ff88);

        // Ghost-ball marker at the required contact position
        const ghost = new THREE.Mesh(
            new THREE.SphereGeometry(Ball.RADIUS, 12, 12),
            new THREE.MeshBasicMaterial({ color: 0x00ff88, wireframe: true, transparent: true, opacity: 0.4 })
        );
        const g = shot.cuePath[1];
        ghost.position.set(g.x, Ball.RADIUS, g.z);
        this.group.add(ghost);

        // Respect the aiming-lines toggle (T)
        this.group.visible = this.game.cueball.showTargetLine;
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
