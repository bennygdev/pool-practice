import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';
import { cushionBounce } from './Cushion.js';
import { clothStep } from './Cloth.js';
import { BALL_RADIUS, BALL_MASS } from './tuning.js';

/**
 * A ball on the table: its mesh and its cannon body, the cloth and cushion
 * physics it runs each substep, and pocketing. WhiteBall adds the cue ball's
 * strike and aiming guides.
 */
class Ball {
    static get RADIUS(){ return BALL_RADIUS; }
    static get MASS(){ return BALL_MASS; }
    static MATERIAL = new CANNON.Material('ballMaterial');

    /** `colour` (0xRRGGBB) draws the ball in that plain colour, as snooker
        balls are; without it a numbered pool ball wears its png. Size and
        weight are the table in play's, fixed when the ball is made. */
    constructor(game, x, z, id = 0, colour = null) {
        this.id = id;
        this.colour = colour;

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
            else if (e.body.material === Ball.MATERIAL) this.game.contacts.record(this, e);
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
        this.rigidBody.position.copy(this.startPosition);
        this.world.removeBody(this.rigidBody);
        this.world.addBody(this.rigidBody);
        this.mesh.position.copy(this.startPosition);
        this.mesh.rotation.set(0, 0, 0);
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

    /** Gone for good (the ball set is being replaced): body out of the
        world, mesh out of the scene and its GPU memory freed. The cue ball's
        texture is shared, so it stays. */
    dispose(){
        this.world.removeBody(this.rigidBody);
        this.mesh.removeFromParent();
        this.mesh.geometry.dispose();
        const material = this.mesh.material;
        if (material.map && material.map !== Ball._cueTex) material.map.dispose();
        material.dispose();
        this.fallen = true;
        this.onTable = false;
        this.disposed = true;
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
        this.game.onPocketed({ event: 'balldrop', id: this.id });
    }

    createBody(x, y, z) {
        const body = new CANNON.Body({
            mass: Ball.MASS, // kg
            position: new CANNON.Vec3(x, y, z), // m
            shape: new CANNON.Sphere(Ball.RADIUS),
            material: Ball.MATERIAL,
        });

        // No engine drag: the cloth model brakes the ball (stepPhysics).
        body.linearDamping = body.angularDamping = 0;
        body.allowSleep = true;
        body.sleepSpeedLimit = 0.06; // m/s
        // Half a second below that speed before the body sleeps, plus half a
        // physics substep. The engine times it on its own clock, which runs
        // for as long as the page is open, and rounding on a clock that has
        // run a while put exactly 0.5 s one substep early or late, so a shot
        // could settle a frame sooner or later than the same shot in a fresh
        // page. Half a substep clear of that, it is always the same substep.
        body.sleepTimeLimit = 0.5 + this.world.fixedTimeStep / 2;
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
        } else if (this.colour !== null){
            // The colour is given as seen on screen (sRGB); materials work
            // in linear light.
            material.color.setHex(this.colour).convertSRGBToLinear();
        } else if (this.id > 0){
            new THREE.TextureLoader().setPath('assets/pool-table/').load(`${this.id}ball.png`, tex => {
                if (this.disposed){ tex.dispose(); return; }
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

    /** The cloth, once per fixed physics substep (never per rendered frame,
        so roll distance doesn't depend on the frame rate): it slides the
        ball until it rolls (Cloth.js). */
    stepPhysics(dt){
        if (this.cushionHits.length) this.resolveCushion(dt);
        if (this.fallen) return;
        const body = this.rigidBody;
        if (body.sleepState === CANNON.Body.SLEEPING) return;
        if (body.position.y > Ball.RADIUS * 1.2) return; // airborne or dropping
        clothStep(body.velocity, body.angularVelocity, dt);
    }

    /** Replace the engine's cushion bounce with Cushion.js's. cannon's
        rebound depends on how far the ball sank in before the contact was
        seen, i.e. on where in a substep it arrived, which flipped retention
        between ~50% and ~90% for near-identical shots. Every approach takes
        it, however slow: a ball brushing the rail (one struck off a frozen
        spot, or rolling along the cushion) gets the same small push back
        and rub as any other. The engine's answer is kept when another ball
        shares the contact (a ball frozen to the rail being struck) or the
        ball is off the bed. A ball that a cluster burst played this step has
        already met the cushion there (BallContacts). */
    resolveCushion(dt){
        const hits = this.cushionHits;
        this.cushionHits = [];
        if (this.fallen) return;
        const first = hits[0];
        if (Math.abs(first.p.y - Ball.RADIUS) > 0.002 || this.touchingBall()) return;
        if (this.game.contacts.burstBodies?.has(this.rigidBody)) return;

        // Deepest first; in a jaw the ball can meet two cushions at once.
        hits.sort((a, b) => b.depth - a.depth);
        let v = first.v, w = first.w, lead = null;
        for (const hit of hits){
            const out = cushionBounce(v, w, hit.n);
            if (!out) continue;   // not approaching: the engine's
            const closing = -(v.x * hit.n.x + v.z * hit.n.z);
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
}

export { Ball };
