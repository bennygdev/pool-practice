import { GameUI } from './GameUI.js';
import { AimAssist } from './AimAssist.js';
import { FreeCam } from './FreeCam.js';
import { SpinControl } from './SpinControl.js';
import { Vector3, Raycaster, Vector2 } from '../../libs/three137/three.module.js';

const Y_AXIS = new Vector3(0, 1, 0);
const AIM_STEP = 0.004;       // radians per arrow-key press (~0.23 deg)
const AIM_STEP_FINE = 0.0008; // with Shift held (~0.05 deg)

class GameState{
    constructor(game)
    {
      this.game = game;
      this.ui = new GameUI();
      this.aimAssist = new AimAssist(game);
      this.freeCam = new FreeCam(game);
      game.freeCam = this.freeCam;
      this.spinControl = new SpinControl((x, y) => this.game.cueball.setSpin(x, y));

      this.state = 'notstarted';
      this.charging = false;
      this.ballsOnTable = [];

      document.getElementById('playBtn').onclick = this.startGame.bind(this);
      document.getElementById('modeBtn').onclick = this.toggleMode.bind(this);
      document.getElementById('freecamBtn').onclick = this.toggleFreeCam.bind(this);
      document.addEventListener( 'keydown', this.keydown.bind(this));
      document.addEventListener( 'keyup', this.keyup.bind(this));
      document.addEventListener( 'click', this.onClick.bind(this));

      document.getElementById('lineBtn').onclick = this.toggleAimLine.bind(this);
      document.getElementById('recommendBtn').onclick = this.recommendShot.bind(this);
      document.getElementById('cancelBtn').onclick = this.cancelCharge.bind(this);
      this.bindHoldRepeat('aimLeftBtn', 1);
      this.bindHoldRepeat('aimRightBtn', -1);

      // On-screen fly pad (mainly for touch devices without a keyboard).
      this.bindMoveButton('fcForward', 'f');
      this.bindMoveButton('fcBack', 'b');
      this.bindMoveButton('fcLeft', 'l');
      this.bindMoveButton('fcRight', 'r');
      this.bindMoveButton('fcUp', 'u');
      this.bindMoveButton('fcDown', 'd');
    }

    /** Press-and-hold an on-screen pad button to fly the free camera. */
    bindMoveButton(id, key){
      const btn = document.getElementById(id);
      if (!btn) return;
      const down = evt => { evt.preventDefault(); this.freeCam.move[key] = 1; };
      const up = () => { this.freeCam.move[key] = 0; };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointerleave', up);
      btn.addEventListener('pointercancel', up);
    }

    canEnterFreeCam(){
      return this.state === 'playing' && !this.charging;
    }

    /** Toggle ball-in-hand free camera mode. */
    toggleFreeCam(){
      const btn = document.getElementById('freecamBtn');
      if (this.freeCam.enabled){
        this.freeCam.disable();
        this.ui.hide('freecamControls');
        this.ui.show('mobileControls');
        this.ui.show('spinControl');
        btn.textContent = 'Free Cam';
        btn.classList.remove('active');
        this.ui.log('Free cam off');
      } else {
        if (!this.canEnterFreeCam()) return;
        this.aimAssist.clear();
        this.freeCam.enable();
        this.ui.show('freecamControls');
        // The aim pad and spin control aren't useful while placing the ball.
        this.ui.hide('mobileControls');
        this.ui.hide('spinControl');
        btn.textContent = 'Exit Cam';
        btn.classList.add('active');
        this.ui.log('Free cam — move to look, drag the cue ball to place it');
      }
    }

    /** Tap-and-hold an aim button to nudge the aim, mirroring arrow-key repeat. */
    bindHoldRepeat(btnId, direction){
      const btn = document.getElementById(btnId);
      let interval = null;
      const start = evt => {
        evt.preventDefault();
        this.adjustAim(direction, false);
        interval = setInterval(() => this.adjustAim(direction, false), 60);
      };
      const stop = () => {
        clearInterval(interval);
        interval = null;
      };
      btn.addEventListener('pointerdown', start);
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointerleave', stop);
      btn.addEventListener('pointercancel', stop);
    }

    showPlayBtn(){
      this.ui.show('playBtn');
    }

    get canShoot(){
      return this.state === 'playing' && this.game.cueball.isSleeping && !this.freeCam.enabled;
    }

    toggleMode(){
      const next = this.game.mode === 'snooker' ? 'billiards' : 'snooker';
      this.game.setMode(next);
      document.getElementById('modeBtn').textContent = next === 'snooker' ? 'Snooker' : 'Billiards';
      this.aimAssist.clear();
      this.ui.log(next === 'billiards'
        ? 'Billiards mode — wide pockets, blue cloth'
        : 'Snooker mode — tight pockets');
    }

    startGame(){
      if (this.freeCam.enabled) this.toggleFreeCam();
      this.game.reset();
      this.spinControl.setSpin(0, 0); // centre-ball each new rack
      this.aimAssist.clear();
      this.ballsOnTable = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
      this.charging = false;
      this.state = 'playing';
      this.ui.hide('message');
      this.ui.showPracticeHud();
      this.ui.log('Practice started — sink them all!');
    }

    keydown( evt ){
      if (evt.code === 'KeyF'){
        evt.preventDefault();
        this.toggleFreeCam();
        return;
      }
      if (this.freeCam.enabled){
        if (evt.code === 'Escape'){ this.toggleFreeCam(); return; }
        this.freeCam.onKeyDown(evt);
        return;
      }

      if (this.state !== 'playing') return;

      switch (evt.code){
        case 'Space':
          evt.preventDefault();
          if (!this.charging && this.canShoot) this.startCharge();
          break;
        case 'ArrowLeft':
          evt.preventDefault();
          this.adjustAim(1, evt.shiftKey);
          break;
        case 'ArrowRight':
          evt.preventDefault();
          this.adjustAim(-1, evt.shiftKey);
          break;
        case 'KeyT':
          this.toggleAimLine();
          break;
        case 'KeyA':
          this.recommendShot();
          break;
        case 'Escape':
          this.cancelCharge();
          break;
      }
    }

    keyup( evt ){
      if (this.freeCam.enabled){ this.freeCam.onKeyUp(evt); return; }
      if (evt.code === 'Space') this.releaseShot();
    }

    toggleAimLine(){
      const cue = this.game.cueball;
      cue.showTargetLine = !cue.showTargetLine;
      this.aimAssist.setVisible(cue.showTargetLine);
      this.ui.log(`Aiming lines ${cue.showTargetLine ? 'on' : 'off'}`);
    }

    onClick( evt ){
      if (this.state !== 'playing' || this.freeCam.enabled) return;
      // Ignore clicks on UI elements
      if (evt.target.closest('button') || evt.target.closest('#help') || evt.target.closest('.gamelog') || evt.target.closest('#spinControl')) return;

      if (this.charging){
        this.releaseShot();
        return;
      }

      if (!this.canShoot) return;

      const mouse = new Vector2();
      mouse.x = ( evt.clientX / window.innerWidth ) * 2 - 1;
      mouse.y = - ( evt.clientY / window.innerHeight ) * 2 + 1;
      const raycaster = new Raycaster();
      raycaster.setFromCamera( mouse, this.game.camera );

      if (raycaster.intersectObject( this.game.cueball.mesh ).length > 0){
        this.startCharge();
      }
    }

    startCharge(){
      this.charging = true;
      this.ui.strengthBar.visible = true;
      this.ui.show('cancelBtn');
    }

    /** Rotate the aim (camera around the cue ball) by a small, precise step. */
    adjustAim(direction, fine){
      if (!this.canShoot) return;
      const step = (fine ? AIM_STEP_FINE : AIM_STEP) * direction;
      const camera = this.game.camera;
      const target = this.game.controls.target;
      const offset = camera.position.clone().sub(target);
      offset.applyAxisAngle(Y_AXIS, step);
      camera.position.copy(target).add(offset);
      this.game.controls.update();
    }

    /** Ball closest to the current aim direction (smallest angular offset). */
    aimedBall(){
      const cue = this.game.cueball;
      const angle = this.game.controls.getAzimuthalAngle();
      const fx = -Math.sin(angle), fz = -Math.cos(angle);

      let best = null, bestDot = -Infinity;
      for (const ball of this.game.balls){
        if (ball === cue || ball.fallen) continue;
        const wx = ball.mesh.position.x - cue.mesh.position.x;
        const wz = ball.mesh.position.z - cue.mesh.position.z;
        const len = Math.hypot(wx, wz);
        if (len < 1e-6) continue;
        const dot = (wx * fx + wz * fz) / len;
        if (dot > bestDot){
          bestDot = dot;
          best = ball;
        }
      }
      return best;
    }

    /** Find the best pot for the ball being aimed at and snap the aim onto it. */
    recommendShot(){
      if (!this.canShoot) return;

      const ball = this.aimedBall();
      if (!ball) return;

      const shot = this.aimAssist.recommend(ball);
      if (!shot){
        this.ui.log(`No pot for the ${ball.id} ball, not even a bank — aim near another ball`);
        return;
      }

      // Rotate the camera so the aim direction matches the shot exactly
      const theta = Math.atan2(-shot.aimDir.x, -shot.aimDir.z);
      const camera = this.game.camera;
      const target = this.game.controls.target;
      const offset = camera.position.clone().sub(target);
      const radius = Math.hypot(offset.x, offset.z);
      camera.position.set(
        target.x + Math.sin(theta) * radius,
        camera.position.y,
        target.z + Math.cos(theta) * radius
      );
      this.game.controls.update();

      this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
    }

    releaseShot(){
      if (!this.charging) return;
      this.charging = false;
      this.ui.strengthBar.visible = false;
      this.ui.hide('cancelBtn');
      this.aimAssist.clear();
      this.game.strikeCueball(this.ui.strengthBar.strength);
    }

    cancelCharge(){
      if (!this.charging) return;
      this.charging = false;
      this.ui.strengthBar.visible = false;
      this.ui.hide('cancelBtn');
    }

    whiteBallEnteredHole() {
      this.ui.log('Scratch! Cue ball respotted.');
    }

    coloredBallEnteredHole(id) {
      if (id === undefined || id === 0) return;

      this.ballsOnTable = this.ballsOnTable.filter( num => num != id );
      this.ui.log(`${id} ball pocketed — ${this.ballsOnTable.length} to go`);

      if (this.ballsOnTable.length === 0) {
        this.state = 'cleared';
        this.ui.showMessage('Table cleared!', 'Nice shooting. Hit Re-rack to go again.');
      }
    }

    update(dt){
      this.ui.update(dt);
    }
}

export { GameState };
