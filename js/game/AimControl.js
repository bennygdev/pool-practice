import { Vector3 } from '../../libs/three137/three.module.js';

const Y_AXIS = new Vector3(0, 1, 0);
const AIM_STEP = 0.004;        // radians per arrow-key press (~0.23°)
const AIM_STEP_FINE = 0.0008;  // with Shift (~0.05°)
// Tilt is about vantage, not precision, so it steps coarser than the aim.
const PITCH_STEP = 0.02;       // radians per up/down press (~1.1°)
const PITCH_STEP_FINE = 0.006; // with Shift (~0.34°)

/**
 * The aim: the orbit camera's azimuth around the cue ball, the stick's own
 * angle in manual-cue mode, or the overhead view's own while it is on.
 */
class AimControl {
    constructor(gameState){
        this.gs = gameState;
        this.game = gameState.game;
    }

    /** Rotate the aim by one small, precise step. */
    nudge(direction, fine){
        const gs = this.gs;
        if (!gs.canShoot) return;
        const step = (fine ? AIM_STEP_FINE : AIM_STEP) * direction;
        if (gs.cueStick.manualActive){
            gs.cueStick.aimAngle += step;
            return;
        }
        if (gs.overhead.enabled){
            gs.overhead.aimAngle += step;
            return;
        }
        const camera = this.game.camera;
        const target = this.game.controls.target;
        const offset = camera.position.clone().sub(target);
        offset.applyAxisAngle(Y_AXIS, step);
        camera.position.copy(target).add(offset);
        this.game.controls.update();
    }

    /** Tilt the orbit camera about the cue ball. Only the polar angle moves,
        so the shot line holds steady; clamped to the orbit's limits. */
    tilt(direction, fine){
        const gs = this.gs;
        if (!gs.canShoot) return;
        if (gs.freeCam.enabled) return; // no orbit while flying
        if (gs.overhead.enabled) return; // nothing to tilt from straight above
        const step = (fine ? PITCH_STEP_FINE : PITCH_STEP) * direction;
        const controls = this.game.controls;
        const camera = this.game.camera;
        const target = controls.target;
        const offset = camera.position.clone().sub(target);
        const radius = offset.length();
        if (radius < 1e-6) return;
        // Keep the azimuth from before the tilt; the floor keeps clear of the
        // pole, where it is undefined.
        const theta = Math.atan2(offset.x, offset.z);
        const phi = Math.acos(Math.max(-1, Math.min(1, offset.y / radius)));
        const minP = Math.max(controls.minPolarAngle, 0.02);
        const newPhi = Math.max(minP, Math.min(controls.maxPolarAngle, phi - step));
        const sinP = Math.sin(newPhi);
        camera.position.set(
            target.x + radius * sinP * Math.sin(theta),
            target.y + radius * Math.cos(newPhi),
            target.z + radius * sinP * Math.cos(theta)
        );
        controls.update();
    }

    /** Swing the aim onto an absolute yaw (as Game.aimAngle() reports it). */
    along(theta){
        const gs = this.gs;
        if (gs.cueStick.manualActive){
            gs.cueStick.aimAngle = theta;
            return;
        }
        if (gs.overhead.enabled){
            gs.overhead.aimAngle = theta;
            return;
        }
        this.orbitTo(theta);
    }

    /** Swing the orbit camera round the cue ball onto yaw `theta`, keeping
        its height and distance. The orbit target is re-pointed at the cue
        ball now, not next frame: the aim is read against it, so a stale
        target gives the wrong angle. */
    orbitTo(theta){
        const camera = this.game.camera;
        const controls = this.game.controls;
        const cue = this.game.cueball;
        const pivot = cue.onTable ? cue.mesh.position : controls.target.clone();
        const offset = camera.position.clone().sub(pivot);
        const radius = Math.hypot(offset.x, offset.z);
        controls.target.copy(pivot);
        camera.position.set(
            pivot.x + Math.sin(theta) * radius,
            camera.position.y,
            pivot.z + Math.cos(theta) * radius
        );
        controls.update();
    }

    /** The legal target closest to the aim direction. */
    aimedBall(){
        const gs = this.gs;
        const cue = this.game.cueball;
        const angle = this.game.aimAngle();
        const fx = -Math.sin(angle), fz = -Math.cos(angle);
        const legal = gs.matchManager.active ? gs.matchManager.targetsFor('player') : gs.practiceTargets();

        let best = null, bestDot = -Infinity;
        for (const ball of legal){
            if (ball === cue || ball.fallen) continue;
            const wx = ball.mesh.position.x - cue.mesh.position.x;
            const wz = ball.mesh.position.z - cue.mesh.position.z;
            const len = Math.hypot(wx, wz);
            if (len < 1e-6) continue;
            const dot = (wx * fx + wz * fz) / len;
            if (dot > bestDot){ bestDot = dot; best = ball; }
        }
        return best;
    }
}

export { AimControl };
