import * as THREE from '../../libs/three137/three.module.js';
import * as CANNON from '../../libs/cannon-es.js';

class Ball{
    static RADIUS = 0.05715 / 2;
    static MASS = 0.17;
    static MATERIAL = new CANNON.Material("ballMaterial");
    // Constant rolling resistance of the cloth (m/s²). Real cloth decelerates a
    // rolling ball at a near-constant rate, so distance scales with v² — hard
    // shots run much further than soft ones. Exponential damping alone can't do
    // that (it punishes speed), so damping is kept low and this does the work.
    // Tuned together with the max shot impulse (StrengthBar): balls launch
    // slower but the cloth brakes gently, so they cover the same realistic
    // distance with a long, lazy roll-out instead of raw speed.
    static ROLL_DECEL = 0.10;
    // The body's light exponential drag (linear and angular alike).
    static DAMPING = 0.1;
    // Constant decay (rad/s²) of spin that isn't clean rolling — the cloth's
    // drilling friction. Kills leftover twirl so balls actually sleep, without
    // braking a rolling ball; big english still survives to the cushion.
    static SPIN_DECEL = 10;

    // Collision "throw": the contact solve deflects the object ball toward the
    // cut side, off the pure ghost-ball line — strongly at slow speed (up to
    // ~16° for a slow 70° cut), mildly (even slightly negative) when fast.
    // Measured in-engine on a grid of cut angle × cue contact speed; both
    // AimAssist and the aiming guide correct with a bilinear lookup into it.
    static THROW_SPEEDS = [0.77, 1.5, 2.76, 4.53];       // m/s at contact
    static THROW_CUTS = [10, 25, 40, 55, 70];            // degrees
    static THROW_GRID = [ // [cut][speed] -> throw in degrees
        [1.23, 0.93, 0.55, 0.95],
        [3.26, 2.33, -0.08, 0.90],
        [5.88, 2.54, -0.61, 0.99],
        [9.67, 3.53, -0.49, 1.35],
        [15.98, 6.92, 1.49, 2.56]
    ];

    static throwDeg(cutDeg, speed){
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

    // Ball-ball friction during the impact itself. With top or back spin the
    // cue ball's surface slides up or down past the object ball's at ωR·cosθ,
    // and the rub takes some of that spin out: a small leftover roll is gripped
    // away almost half-way (why a firm centre ball from close in stops dead),
    // big spin loses only a few percent. The engine's own ball-ball friction is
    // kept low for aiming and can't carry the modelled spin anyway, so the
    // cue's follow/draw model applies this by hand. μ falls off with sliding
    // speed (Alciatore's measured ball-ball curve), so slow screw suffers most.
    // k = ωR/v of the cue at contact; returns k after the impact.
    static impactSpin(k, speed, cosT, e){
        const slip = Math.abs(k) * speed * cosT; // m/s, vertical at the contact
        if (slip < 1e-6) return k;
        const mu = 9.951e-3 + 0.108 * Math.exp(-1.088 * slip);
        // Friction impulse per unit mass: capped by μ·N, or by what stops the
        // rub outright (the spin of both balls plus the cue's own lift).
        const jt = Math.min(mu * 0.5 * (1 + e) * cosT * speed,
                            slip / (5 * cosT * cosT + 1));
        return k - Math.sign(k) * 2.5 * cosT * jt / speed;
    }

    /** How far a ball rolling at v runs on open cloth before it stops. Two
        brakes act on it — the constant ROLL_DECEL a and the damping k (cannon
        applies v *= (1 - d)^dt) — so dv/dt = -a - k·v, which integrates to
        this. Far longer than a v²-per-metre rule at low speed: the slow end of
        a roll is mostly the constant brake. */
    static rollDistance(v){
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

        // Sound on impact — ball/ball, cushions, and drops. The cue ball adds
        // its own separate collide listener for spin; cannon runs both.
        this.rigidBody.addEventListener('collide', (e) => this.game.onBallCollide(this, e));

        this.name = `ball${id}`;
    }

    get isSleeping(){
      return this.rigidBody.sleepState == CANNON.Body.SLEEPING;
    }

    reset(){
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

    /** Take the ball off the table entirely — not potted, just not in play
        (used by the empty-table / ball-setup practice modes). Mirrors the
        potted state: body out of the world, mesh hidden, treated as `fallen`
        by every aim/sweep so it's ignored while off the table. */
    removeFromTable(){
      this.rigidBody.velocity = new CANNON.Vec3(0);
      this.rigidBody.angularVelocity = new CANNON.Vec3(0);
      this.world.removeBody(this.rigidBody);
      this.fallen = true;
      this.onTable = false;
      this.mesh.visible = false;
    }

    /** Drop the ball back onto the table at (x, z), at rest. Re-adds the body
        if it was off the table (summoned from the catalogue or re-racked). */
    placeAt(x, z){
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
      // Read the fall speed before zeroing it, so a ball trickling in sounds
      // softer than one slammed home.
      const v = this.rigidBody.velocity;
      if (this.game.sound && !this.game.simEvents) this.game.sound.pocket(Math.hypot(v.x, v.y, v.z));

      this.rigidBody.velocity = new CANNON.Vec3(0);
      this.rigidBody.angularVelocity = new CANNON.Vec3(0);
      this.world.removeBody(this.rigidBody);
      this.fallen = true;
      this.onTable = false; // potted — no longer on the bed (unticks it in the catalogue)
      this.mesh.visible = false;
      this.game.updateUI({event: 'balldrop', id: this.id } );
    }
    
    createBody(x,y,z) {
      const body = new CANNON.Body({
        mass: Ball.MASS, // kg
        position: new CANNON.Vec3(x,y,z), // m
        shape: new CANNON.Sphere(Ball.RADIUS),
        material: Ball.MATERIAL
      });
    
      // Light exponential drag only — the cloth's real braking is the constant
      // ROLL_DECEL applied in update(). Together they keep a gentle
      // end-of-roll glide while letting fast shots carry properly.
      body.linearDamping = body.angularDamping = Ball.DAMPING;
      body.allowSleep = true;

      // Sleep parameters
      body.sleepSpeedLimit = 0.06; // m/s — let the final creep play out before sleeping
      body.sleepTimeLimit = 0.5; // Body falls asleep after 0.5s below the speed limit
    
      return body;
    }

    /** Equirect canvas texture for the cue ball: cream base, six red dots
        spread over the sphere (Aramith practice-ball style). Built once. */
    static cueBallTexture(){
      if (Ball._cueTex) return Ball._cueTex;
      const canvas = document.createElement('canvas');
      canvas.width = 256; canvas.height = 128;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffeecd';
      ctx.fillRect(0, 0, 256, 128);
      ctx.fillStyle = '#c22323';
      // (u, v) pairs kept off the poles where equirect mapping smears.
      const dots = [[0.08, 0.48], [0.33, 0.30], [0.58, 0.52], [0.83, 0.33], [0.21, 0.72], [0.70, 0.75]];
      for (const [u, v] of dots){
        ctx.beginPath();
        ctx.arc(u * 256, v * 128, 5, 0, Math.PI * 2);
        ctx.fill();
      }
      Ball._cueTex = new THREE.CanvasTexture(canvas);
      return Ball._cueTex;
    }

    createMesh (scene) {
        const geometry = new THREE.SphereGeometry(Ball.RADIUS, 24, 24);
        //randomize geometry rotation to avoid pattern
        geometry.rotateX(Math.random() * Math.PI);
        geometry.rotateY(Math.random() * Math.PI);
        geometry.rotateZ(Math.random() * Math.PI);

        const material = new THREE.MeshStandardMaterial({
            metalness: 0.0,
            roughness: 0.1,
            envMap: scene.environment,
        });

        if (this.id == 0) {
          // Practice ("measle") cue ball: small red dots make spin readable —
          // without them a plain sphere shows no rotation at all, so draw and
          // follow look like the ball sliding around by remote control.
          material.map = Ball.cueBallTexture();
        }
  
        if (this.id>0){
            const textureLoader = new THREE.TextureLoader().setPath('../../assets/pool-table/').load(`${this.id}ball.png`, tex => {
                material.map = tex;
                material.needsUpdate = true;
            });
        }
  
        const mesh = new THREE.Mesh(geometry, material);

        //add ball type of cue, solid, stripe and black
        if (this.id == 0) {
          mesh.ballType = 'cue';
        } else if (this.id < 8) {
          mesh.ballType = 'solid';
        } else if (this.id == 8) {
          mesh.ballType = 'black';
        } else {
          mesh.ballType = 'striped';
        }
    
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `ball${this.id}`;
        scene.add(mesh); 

        return mesh;
    };
 
    /** Physics-model advance: the constant cloth braking. Runs once per FIXED
        physics substep (from Game's step loop), NOT per rendered frame — so the
        distance a ball rolls is decided by simulated time alone and no longer
        drifts with the frame rate or a lag spike. dt is always the fixed step. */
    stepPhysics(dt){
        if (this.fallen) return;
        this.applyRollingResistance(dt);
    }

    /** Per-frame visual sync: copy the body pose onto the mesh and catch drops.
        No physics here — see stepPhysics. */
    update(dt){
        if (this.fallen) return;

        this.mesh.position.copy(this.rigidBody.position);
        this.mesh.quaternion.copy(this.rigidBody.quaternion);

        // Has the ball fallen into a hole?
        if (this.rigidBody.position.y < -Ball.RADIUS && !this.fallen) {
          this.onEnterHole();
        }
    }

    /** Pocket capture. Called every physics substep (from Game's postStep hook),
        not once per rendered frame like update() — a full-power ball leaps ~15 cm
        between frames and would skip clean over the pocket, and the raw solver
        lets a fast ball reach the back of the pocket while still at bed height and
        rebound onto the table (the "obvious pot that flew out"). Once a ball's
        centre is over a pocket throat it is going in, so cap the speed that would
        carry it into the far jaw — keeping its heading, so an angled entry still
        curves in — and give it a downward nudge to commit it to the drop. The
        existing y < -RADIUS test in update() then does the actual potting. */
    pocketCapture(centers, radius){
        if (this.fallen) return;
        const body = this.rigidBody;
        const p = body.position;
        if (p.y > Ball.RADIUS * 1.5) return; // hopping / already dropping — leave it

        const v = body.velocity;
        const horiz = Math.hypot(v.x, v.z);
        // A near-stationary ball (a placed/dragged ball, or one trickling in with
        // no energy to fly out) is left to the ordinary physics; only balls
        // actually moving across a mouth need rescuing from the rebound.
        if (horiz < 0.15) return;

        let over = false;
        const rSq = radius * radius;
        for (const c of centers){
            const dx = p.x - c.x, dz = p.z - c.z;
            if (dx * dx + dz * dz < rSq){ over = true; break; }
        }
        if (!over) return;

        const CAP = 1.2;                                   // m/s across the mouth: too slow to rattle out
        if (horiz > CAP){ const s = CAP / horiz; v.x *= s; v.z *= s; }
        if (v.y > -0.4) v.y = -0.4;                        // make sure it sinks, not skates the lip
    }

    /** Constant cloth rolling resistance plus drilling friction. The linear
        slow-down scales v and the matching rolling spin together so the
        floor-contact friction doesn't fight it; separately, any spin that
        isn't clean rolling (side english, leftover twirl once the ball has
        stopped) decays at a constant rate so balls settle and sleep. */
    applyRollingResistance(dt){
        const body = this.rigidBody;
        if (body.sleepState === CANNON.Body.SLEEPING) return;
        if (body.position.y > Ball.RADIUS * 1.2) return; // airborne / dropping into a pocket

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