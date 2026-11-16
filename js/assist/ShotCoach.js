import { Table } from '../physics/Table.js';
import { ballName } from '../match/SnookerSpec.js';

// A ball that came within this of the pocket's aim point and stayed up
// rattled in the jaws (pool tables). The snooker table's pockets are
// smaller, so there it is the same share of the pocket's hole.
const RATTLE = 0.12;
const cornerHole = mode => Table.layout(mode).pockets.find(p => p.sx !== 0).holeRadius;
const rattleOn = mode => Table.isSnooker(mode) ? RATTLE * cornerHole(mode) / cornerHole('billiards') : RATTLE;

/**
 * After a missed pot, says whether it was pace or angle. Only speaks when the
 * first object ball moved was clearly heading for a pocket, and not after a
 * kick (the cue ball turned by a cushion before it met a ball).
 */
class ShotCoach {
    constructor(game, aimAssist, ui){
        this.game = game;
        this.aimAssist = aimAssist;
        this.ui = ui;
        this.watching = null;
    }

    /** A shot has just been struck: watch it. */
    watch(){
        this.watching = { firstBall: null, minDist: Infinity, cueDir: null, kicked: false };
    }

    reset(){
        this.watching = null;
    }

    update(){
        const c = this.watching;
        if (!c) return;
        const balls = this.game.balls;

        // Only a cushion turns the cue ball this sharply in one frame.
        const cue = this.game.cueball;
        if (cue.firstContactId === null){
            const v = cue.rigidBody.velocity;
            const sp = Math.hypot(v.x, v.z);
            if (sp > 0.05){
                const dir = { x: v.x / sp, z: v.z / sp };
                if (c.cueDir && dir.x * c.cueDir.x + dir.z * c.cueDir.z < 0.95) c.kicked = true;
                c.cueDir = dir;
            }
        }

        if (!c.firstBall){
            for (const ball of balls){
                if (ball.id === 0 || ball.fallen) continue;
                const v = ball.rigidBody.velocity;
                const sp = Math.hypot(v.x, v.z);
                if (sp < 0.05) continue;

                const start = { x: ball.rigidBody.position.x, z: ball.rigidBody.position.z };
                const dir = { x: v.x / sp, z: v.z / sp };
                // Only coach a clear attempt (within 12° of a pocket).
                let target = null;
                for (const pocket of this.aimAssist.pockets){
                    const T = this.aimAssist.pocketTarget(pocket, start);
                    let px = T.x - start.x, pz = T.z - start.z;
                    const dist = Math.hypot(px, pz);
                    if (dist < 1e-6) continue;
                    px /= dist; pz /= dist;
                    const ang = Math.acos(Math.max(-1, Math.min(1, px * dir.x + pz * dir.z))) * 180 / Math.PI;
                    if (ang < 12 && (!target || ang < target.ang)){
                        target = { pocket, T, ang, dist, px, pz };
                    }
                }
                if (!target || c.kicked){ this.watching = null; return; }
                c.firstBall = ball;
                c.start = start;
                c.dir = dir;
                c.target = target;
                break;
            }
            if (!c.firstBall) return;
        }

        const ball = c.firstBall;
        if (ball.fallen){ this.watching = null; return; }

        const p = ball.rigidBody.position;
        const d = Math.hypot(p.x - c.target.T.x, p.z - c.target.T.z);
        if (d < c.minDist) c.minDist = d;

        if (!balls.every(b => b.fallen || b.isSleeping)) return;

        // Settled and the ball didn't drop.
        this.watching = null;
        const t = c.target;
        // Snooker names the ball by its colour, with no dashes in the words.
        const snooker = this.game.onSnooker;
        const name = snooker ? `The ${ballName(ball.id)}` : `${ball.id} ball`;
        const dash = snooker ? ':' : ' —';
        if (c.minDist < rattleOn(this.game.mode)){
            this.ui.log(`${name} rattled the ${t.pocket.name}${snooker ? ': try' : ' — try'} a touch less power`);
        } else if (t.ang <= 2.5){
            const travelled = Math.hypot(p.x - c.start.x, p.z - c.start.z);
            this.ui.log(travelled < t.dist - 0.1
                ? `${name}${dash} right line, not enough power`
                : `${name}${dash} so close, a hair off the ${t.pocket.name}`);
        } else {
            // Fuller or thinner, measured against the cue ball's travel.
            const cueDir = this.game.cueball.shotDir;
            const pocketDot = t.px * cueDir.x + t.pz * cueDir.z;
            const departDot = c.dir.x * cueDir.x + c.dir.z * cueDir.z;
            const hint = pocketDot > departDot ? 'hit it fuller' : 'hit it thinner';
            this.ui.log(`${name} missed the ${t.pocket.name} by ~${Math.round(t.ang)}°${snooker ? ':' : ' —'} power looked fine, ${hint}`);
        }
    }
}

export { ShotCoach };
