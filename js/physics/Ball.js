import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { cushionBounce } from './Cushion.js';
import { clothStep, throwDeg as clothThrowDeg } from './Cloth.js';
import { isCloth } from './mode.js';
import { CLOTH_MU_R } from './tuning.js';

class Ball{
    static RADIUS = 0.05715 / 2;
    static MASS = 0.17;
    static MATERIAL = new CANNON.Material("ballMaterial");
    // Cloth rolling resistance (m/s²). Real cloth brakes at a near-constant
    // rate, so roll distance grows with v²; exponential damping alone can't do
    // that. Tuned together with MAX_IMPULSE.
    static ROLL_DECEL = 0.10;
    // Light exponential drag on the body, linear and angular.
    static DAMPING = 0.1;
    // Constant decay (rad/s²) of spin that isn't clean rolling, so balls settle
    // and sleep.
    static SPIN_DECEL = 10;

    // Collision throw: the contact solve deflects the object ball toward the
    // cut side, most at slow speed. Measured in-engine over cut angle and cue
    // contact speed; AimAssist and the aim guide correct with a bilinear lookup.
    static THROW_SPEEDS = [0.77, 1.5, 2.76, 4.53];       // m/s at contact
    static THROW_CUTS = [10, 25, 40, 55, 70];            // degrees
    static THROW_GRID = [ // [cut][speed] -> throw in degrees
        [1.23, 0.93, 0.55, 0.95],
        [3.26, 2.33, -0.08, 0.90],
        [5.88, 2.54, -0.61, 0.99],
        [9.67, 3.53, -0.49, 1.35],
        [15.98, 6.92, 1.49, 2.56]
    ];

    /** Throw in degrees for a cut angle and contact speed. */
    static throwDeg(cutDeg, speed){
        if (isCloth()) return clothThrowDeg(cutDeg, speed);
        const S = Ball.THROW_SPEEDS, C = Ball.THROW_CUTS, G = Ball.THROW_GRID;
        if (cutDeg <= 0) return 0;
        const v = Math.min(Math.max(speed, S[0]), S[S.length - 1]);
        let si = 0;
        while (si < S.length - 2 && v > S[si + 1]) si++;
        const sf = (v - S[si]) / (S[si + 1] - S[si]);
        const row = ci => G[ci][si] + sf * (G[ci][si + 1] - G[ci][si]);
        if (cutDeg <= C[0]) return row(0) * cutDeg / C[0]; // taper to 0 head-on
        let ci = 0;
        while (ci < C.length - 2 && cutDeg > C[ci + 1]) ci++;
        const cf = Math.min(1, (cutDeg - C[ci]) / (C[ci + 1] - C[ci]));
        return row(ci) + cf * (row(ci + 1) - row(ci));
    }

    /** Spin rubbed off the cue ball by ball-ball friction during the impact.
        A small leftover roll loses up to ~40% (why a firm centre ball from
        close in stops dead); big spin loses only a few percent. μ follows
        Alciatore's measured ball-ball curve. The engine's own ball-ball
        friction is kept low for accurate aiming, so the follow/draw model
        applies this by hand. k = ωR/v at contact; returns k after impact. */
    static impactSpin(k, speed, cosT, e){
        const slip = Math.abs(k) * speed * cosT; // m/s, vertical at the contact
        if (slip < 1e-6) return k;
        const mu = 9.951e-3 + 0.108 * Math.exp(-1.088 * slip);
        // Friction impulse per unit mass: capped by μ·N, or by what stops the
        // rub outright.
        const jt = Math.min(mu * 0.5 * (1 + e) * cosT * speed,
                            slip / (5 * cosT * cosT + 1));
        return k - Math.sign(k) * 2.5 * cosT * jt / speed;
    }

    /** Distance a ball rolling at v covers before it stops, under the constant
        ROLL_DECEL a plus cannon's damping k: dv/dt = -a - k·v. */
    static rollDistance(v){
        if (isCloth()) return v * v / (2 * CLOTH_MU_R * 9.81); // constant resistance only
        const a = Ball.ROLL_DECEL, k = -Math.log(1 - Ball.DAMPING);
        return v / k - (a / (k * k)) * Math.log(1 + k * v / a);
    }

    constructor(game, x, z, id=0) {
        this.id = id;

        this.startPosition = new THREE.Vector3(x, Ball.RADIUS, z);
        this.mesh = this.createMesh(game.scene);

        this.world = game.world;
        this.game = game;

        this.rigidBody = this.createBody(x, Ball.RADIUS, z);
        this.world.addBody(this.rigidBody);
        this.reset();

        // New cushion contacts this substep, settled in stepPhysics.
        this.cushionHits = [];

        this.rigidBody.addEventListener('collide', (e) => {
            if (e.body.rail) this.recordCushionHit(e);
            else if (e.body.material === Ball.MATERIAL && isCloth()) this.game.recordBallHit(this, e);
            this.game.onBallCollide(this, e);
        });
    }

    /** A new cushion contact, seen before the solve: keep the incoming state
        and the overlap so stepPhysics can replace the engine's bounce. The
        normal comes from the cushion's true outline: the engine's jaws are
        polygons, and it reports the first corner it finds inside the ball,
        so round jaws bounced like facets and mirrored jaws differently. */
    recordCushionHit(e){
        const c = e.contact, body = this.rigidBody;
        // ni runs from bi to bj; a top or bottom contact isn't the cushion face.
        if (Math.hypot(c.ni.x, c.ni.z) < 0.5) return;
        const p = body.position;
        const nose = e.body.nose(p);
        this.cushionHits.push({
            n: nose.n, depth: Ball.RADIUS - nose.dist,
            p: { x: p.x, y: p.y, z: p.z },
            v: { x: body.velocity.x, y: body.velocity.y, z: body.velocity.z },
            w: { x: body.angularVelocity.x, y: body.angularVelocity.y, z: body.angularVelocity.z },
        });
    }

    get isSleeping(){
        return this.rigidBody.sleepState == CANNON.Body.SLEEPING;
    }

    reset(){
        this.game.pottedBalls?.remove(this);
        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.copy( this.startPosition );
        this.world.removeBody(this.rigidBody);
        this.world.addBody(this.rigidBody);
        this.mesh.position.copy( this.startPosition );
        this.mesh.rotation.set(0,0,0);
        this.mesh.visible = true;
        this.fallen = false;
        this.onTable = true;
    }

    /** Take the ball out of play without potting it: body removed, mesh
        hidden, and treated as fallen by every aim and sweep. */
    removeFromTable(){
        this.game.pottedBalls?.remove(this);
        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.world.removeBody(this.rigidBody);
        this.fallen = true;
        this.onTable = false;
        this.mesh.visible = false;
    }

    /** Put the ball on the table at (x, z), at rest. */
    placeAt(x, z){
        this.game.pottedBalls?.remove(this);
        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.rigidBody.position.set(x, Ball.RADIUS, z);
        this.rigidBody.quaternion.set(0, 0, 0, 1);
        this.world.removeBody(this.rigidBody);
        this.world.addBody(this.rigidBody);
        this.rigidBody.sleep();
        this.mesh.position.set(x, Ball.RADIUS, z);
        this.mesh.quaternion.set(0, 0, 0, 1);
        this.mesh.visible = true;
        this.fallen = false;
        this.onTable = true;
    }

    onEnterHole() {
        // Read the fall speed before zeroing it: a ball trickling in sounds softer.
        const body = this.rigidBody, v = body.velocity, w = body.angularVelocity;
        if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));
        const from = {
            p: { x: body.position.x, y: body.position.y, z: body.position.z },
            v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z },
        };

        this.rigidBody.velocity = new CANNON.Vec3(0);
        this.rigidBody.angularVelocity = new CANNON.Vec3(0);
        this.world.removeBody(this.rigidBody);
        this.fallen = true;
        this.onTable = false;
        // A real pot drops into its pocket and stays in view there; in the
        // shadow simulation the ball just goes (its snapshot restores it).
        const shown = !this.game.simEvents && this.game.pottedBalls?.add(this, from);
        if (!shown) this.mesh.visible = false;
        this.game.updateUI({event: 'balldrop', id: this.id } );
    }

    createBody(x,y,z) {
        const body = new CANNON.Body({
            mass: Ball.MASS, // kg
            position: new CANNON.Vec3(x,y,z), // m
            shape: new CANNON.Sphere(Ball.RADIUS),
            material: Ball.MATERIAL
        });

        // Light drag only; the cloth's braking is ROLL_DECEL in stepPhysics().
        body.linearDamping = body.angularDamping = Ball.DAMPING;
        body.allowSleep = true;
        body.sleepSpeedLimit = 0.06; // m/s
        body.sleepTimeLimit = 0.5;   // s below that speed before the body sleeps
        return body;
    }

    /** Cue ball texture: cream with six red dots, so spin is visible. */
    static cueBallTexture(){
        if (Ball._cueTex) return Ball._cueTex;
        const canvas = document.createElement('canvas');
        canvas.width = 256; canvas.height = 128;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffeecd';
        ctx.fillRect(0, 0, 256, 128);
        ctx.fillStyle = '#c22323';
        // (u, v) kept off the poles, where the equirect mapping smears.
        const dots = [[0.08, 0.48], [0.33, 0.30], [0.58, 0.52], [0.83, 0.33], [0.21, 0.72], [0.70, 0.75]];
        for (const [u, v] of dots){
            ctx.beginPath();
            ctx.arc(u * 256, v * 128, 5, 0, Math.PI * 2);
            ctx.fill();
        }
        Ball._cueTex = new THREE.CanvasTexture(canvas);
        return Ball._cueTex;
    }

    createMesh(scene){
        const geometry = new THREE.SphereGeometry(Ball.RADIUS, 24, 24);
        // Random orientation so the racked numbers don't all face the same way.
        geometry.rotateX(Math.random() * Math.PI);
        geometry.rotateY(Math.random() * Math.PI);
        geometry.rotateZ(Math.random() * Math.PI);

        const material = new THREE.MeshStandardMaterial({
            metalness: 0.0,
            roughness: 0.1,
            envMap: scene.environment,
        });

        if (this.id === 0){
            material.map = Ball.cueBallTexture();
        } else if (this.id > 0){
            new THREE.TextureLoader().setPath('assets/pool-table/').load(`${this.id}ball.png`, tex => {
                material.map = tex;
                material.needsUpdate = true;
            });
        }

        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `ball${this.id}`;
        scene.add(mesh);
        return mesh;
    }

    /** Cloth braking, once per fixed physics substep (never per rendered
        frame, so roll distance doesn't depend on the frame rate). */
    stepPhysics(dt){
        if (this.cushionHits.length) this.resolveCushion(dt);
        if (this.fallen) return;
        if (isCloth()) this.applyCloth(dt);
        else this.applyRollingResistance(dt);
    }

    /** New physics: the cloth slides the ball until it rolls (Cloth.js). */
    applyCloth(dt){
        const body = this.rigidBody;
        if (body.sleepState === CANNON.Body.SLEEPING) return;
        if (body.position.y > Ball.RADIUS * 1.2) return; // airborne or dropping
        clothStep(body.velocity, body.angularVelocity, dt);
    }

    /** Replace the engine's cushion bounce with Cushion.js's. cannon's
        rebound depends on how far the ball sank in before the contact was
        seen, i.e. on where in a substep it arrived, which flipped retention
        between ~50% and ~90% for near-identical shots. The engine's answer is
        kept when another ball shares the contact (a ball frozen to the rail
        being struck) or the ball is off the bed. */
    resolveCushion(dt){
        const hits = this.cushionHits;
        this.cushionHits = [];
        if (this.fallen) return;
        const first = hits[0];
        if (Math.abs(first.p.y - Ball.RADIUS) > 0.002 || this.touchingBall()) return;

        // Deepest first; in a jaw the ball can meet two cushions at once.
        hits.sort((a, b) => b.depth - a.depth);
        let v = first.v, w = first.w, lead = null;
        const grip = !isCloth();
        for (const hit of hits){
            const out = cushionBounce(v, w, hit.n, grip);
            if (!out) continue;
            const closing = -(v.x * hit.n.x + v.z * hit.n.z);
            if (closing < 0.02) continue; // resting or grazing: the engine's
            if (!lead) lead = { hit, closing, v };
            v = out.v;
            w = out.w;
        }
        if (!lead) return;

        // Continuous in time: back up to where the ball first touched, then
        // run the rest of this substep at the new velocity. A shot that
        // arrives a fraction of a step later finishes a fraction further on.
        const tau = Math.min(dt, Math.max(0, lead.hit.depth) / lead.closing);
        const body = this.rigidBody;
        body.position.set(
            first.p.x - lead.v.x * tau + v.x * (tau + dt),
            first.p.y,
            first.p.z - lead.v.z * tau + v.z * (tau + dt));
        body.velocity.set(v.x, 0, v.z);
        body.angularVelocity.set(w.x, w.y, w.z);
    }

    /** Whether the engine has this ball in contact with another ball. */
    touchingBall(){
        const body = this.rigidBody;
        for (const c of this.world.contacts){
            const other = c.bi === body ? c.bj : c.bj === body ? c.bi : null;
            if (other && other.material === Ball.MATERIAL) return true;
        }
        return false;
    }

    /** Per-frame visual sync and pot detection. No physics here. */
    update(dt){
        if (this.fallen) return;

        this.mesh.position.copy(this.rigidBody.position);
        this.mesh.quaternion.copy(this.rigidBody.quaternion);

        if (this.rigidBody.position.y < -Ball.RADIUS && !this.fallen) {
            this.onEnterHole();
        }
    }

    /** Runs every physics substep (Game's postStep hook). The raw solver lets
        a fast ball reach the back of a pocket while still at bed height and
        bounce back out, so once a moving ball's centre is over a pocket
        throat, cap its speed (keeping its heading) and push it down.
        update() then pots it. */
    pocketCapture(pockets){
        if (this.fallen) return;
        const body = this.rigidBody;
        const p = body.position;
        if (p.y > Ball.RADIUS * 1.5) return; // hopping or already dropping

        const v = body.velocity;
        const horiz = Math.hypot(v.x, v.z);
        if (horiz < 0.15) return; // slow balls are left to the ordinary physics

        // Over a hole's circle (Table.pocketCenters): the bed ends at it.
        let over = false;
        for (const c of pockets){
            const dx = p.x - c.cx, dz = p.z - c.cz;
            if (dx * dx + dz * dz < c.r * c.r){ over = true; break; }
        }
        if (!over) return;

        const CAP = 1.2;                                   // m/s: too slow to rattle out
        if (horiz > CAP){ const s = CAP / horiz; v.x *= s; v.z *= s; }
        if (v.y > -0.4) v.y = -0.4;                        // sink rather than skate the lip
    }

    /** Constant cloth braking (scaling the rolling spin with v so the floor
        friction doesn't fight it), plus a constant decay of any spin that
        isn't clean rolling. */
    applyRollingResistance(dt){
        const body = this.rigidBody;
        if (body.sleepState === CANNON.Body.SLEEPING) return;
        if (body.position.y > Ball.RADIUS * 1.2) return; // airborne or dropping

        const v = body.velocity;
        const av = body.angularVelocity;
        const speed = Math.hypot(v.x, v.z);

        if (speed > 1e-4){
            const f = Math.max(0, 1 - (Ball.ROLL_DECEL * dt) / speed);
            v.x *= f;
            v.z *= f;
            av.x *= f;
            av.z *= f;
        }

        // Spin not explained by rolling: ω_roll = (v.z, 0, -v.x) / R
        const R = Ball.RADIUS;
        const rx = av.x - v.z / R;
        const ry = av.y;
        const rz = av.z + v.x / R;
        const rMag = Math.hypot(rx, ry, rz);
        if (rMag > 1e-4){
            const g = Math.max(0, 1 - (Ball.SPIN_DECEL * dt) / rMag);
            av.x = v.z / R + rx * g;
            av.y = ry * g;
            av.z = -v.x / R + rz * g;
        }
    }
}

export { Ball };
