import { GameUI } from './GameUI.js';
import { AimAssist } from './AimAssist.js';
import { GhostBall } from './GhostBall.js';
import { ParallelAim } from './ParallelAim.js';
import { ShotAdvisor } from './ShotAdvisor.js';
import { FreeCam } from './FreeCam.js';
import { SpinControl } from './SpinControl.js';
import { CueStick } from './CueStick.js';
import { MatchManager } from './MatchManager.js';
import { TEMPLATES, templateSVG } from './PracticeTemplates.js';
import { BREAK_SCALE, BREAK_TIMED_SCALE, BREAK_ZONES, MAX_IMPULSE } from './StrengthBar.js';
import { trackAction } from './tracker.js';
import { EightBallRules, NineBallRules, tableView } from './Rules.js';
import { RackStrip } from './RackStrip.js';
import { PositionSearch } from './PositionSearch.js';
import { A, SETTLE, SLIP_DECEL, TIP_K } from './ShotAdvisor.js';
import { Ball } from './Ball.js';
import { Table } from './Table.js';
import { Vector3, Raycaster, Vector2 } from '../../libs/three137/three.module.js';

const Y_AXIS = new Vector3(0, 1, 0);
const AIM_STEP = 0.004;       // radians per arrow-key press (~0.23 deg)
const AIM_STEP_FINE = 0.0008; // with Shift held (~0.05 deg)
// Tilting the view up/down is about vantage, not precision aim, so it steps
// coarser than the sideways fine-aim above (a hold sweeps the range in seconds).
const PITCH_STEP = 0.02;      // radians per up/down press (~1.1 deg)
const PITCH_STEP_FINE = 0.006;// with Shift held (~0.34 deg)

class GameState{
    constructor(game)
    {
      this.game = game;
      this.ui = new GameUI();
      this.aimAssist = new AimAssist(game);
      // Ghost cue ball: a one-press contact mark that fades on its own. Its own
      // scene group, so the aim assist's clear() calls leave it alone.
      this.ghostBall = new GhostBall(game);
      // Parallel aiming: the same shot the ghost mark reads, shown as the two
      // contact dots and nothing else — and left up rather than faded out.
      this.parallelAim = new ParallelAim(game);
      // The shot brain, shared by the AI opponent and the player's coach —
      // built before MatchManager so the AI it creates can reach it.
      this.advisor = new ShotAdvisor(game);
      this.freeCam = new FreeCam(game);
      game.freeCam = this.freeCam;
      this.spinControl = new SpinControl((x, y) => this.game.cueball.setSpin(x, y));
      this.cueStick = new CueStick(game, this);
      this.matchManager = new MatchManager(game, this);

      // The rules of the game on the table: null on a bare sandbox table, an
      // EightBallRules / NineBallRules after a rack (practice or match). Free
      // practice asks it which ball is next; the match manager asks it
      // everything. Set by resetTable.
      this.rules = null;
      // Which game "Play again" re-racks.
      this.practiceGame = '8ball';
      // Which game the next match plays; the main-menu chooser sets it.
      this.matchGame = '8ball';
      // The 9-ball box across the top: the nine in order, potted greyed, the
      // lowest still up ringed as next, and in a match the two name tabs
      // above them. refreshStrip / renderNineHud keep it honest.
      this.strip = new RackStrip(document.getElementById('nineHud'));
      // The 9-ball A key's search, while it is working. update() drives it
      // one simulation per frame and applies the answer when it finishes.
      this.positionSearch = null;

      this.state = 'notstarted';
      this.charging = false;
      this.ballsOnTable = [];
      // 'rack' = classic 8-ball rack (clear-the-table goal); 'sandbox' = empty
      // table you populate yourself from the ball catalogue.
      this.practiceMode = null;
      // The rack in front of you hasn't been broken yet — free practice's own
      // version of the match's isBreak, and what unlocks the 150% power bar.
      this.breakPending = false;
      this.placeMode = false;   // ball-setup drawer + drag-any-ball camera
      // this._sightBeforeCam = false; // retired with sight view, below
      this.templatesOpen = false;
      // Lesson mode: a miss rewinds the table to the state before the shot; a
      // pot lets you carry on. A toggle covering all of free practice.
      this.lessonMode = false;     // toggle preference
      this.lessonActive = false;   // actually enforcing right now
      this.lessonSnapshot = null;  // table state to rewind to
      this.lessonPending = false;  // a shot is in flight, awaiting the verdict
      this.lessonPotted = 0;
      this.lessonScratch = false;
      this.lessonSettle = 0;       // grace time before judging the shot settled
      // 9-ball lesson: the lowest ball when the shot was struck. The cue ball
      // had to touch it first or the shot is rewound like a miss.
      this.lessonLowest = null;
      // Timed break: the break's power bar becomes a needle sweeping nested
      // scoring zones, topping out at 200% for the middle one. Covers free
      // practice and matches alike, and the AI plays the same bar (badly, at
      // the lower difficulties). Off by default — the plain 150% bar is the
      // default break, this is opt-in.
      this.timedBreak = false;
      // Set while the AI is playing its break on that same meter, which is
      // also what stops update() from re-arming the bar underneath it.
      this.aiMeter = null;

      // "Play 8-ball" racks the pyramid; the main-menu Free Practice starts empty.
      document.getElementById('playBtn').onclick = this.rack8Ball.bind(this);
      document.getElementById('play9Btn').onclick = this.rack9Ball.bind(this);
      document.getElementById('menuMatchBtn').onclick = () => {
        this.ui.hide('mainMenu');
        this.ui.show('difficultyMenu');
      };
      document.getElementById('menuPracticeBtn').onclick = this.startPractice.bind(this);
      document.getElementById('catalogBtn').onclick = this.toggleCatalog.bind(this);
      document.getElementById('catalogClose').onclick = this.exitPlaceMode.bind(this);
      document.getElementById('clearBtn').onclick = this.emptyTable.bind(this);
      document.getElementById('templatesBtn').onclick = this.toggleTemplates.bind(this);
      document.getElementById('templatesClose').onclick = this.closeTemplates.bind(this);
      document.getElementById('lessonBtn').onclick = this.toggleLesson.bind(this);
      document.getElementById('timedBtn').onclick = this.toggleTimedBreak.bind(this);
      document.getElementById('diffBackBtn').onclick = () => {
        this.ui.hide('difficultyMenu');
        this.ui.show('mainMenu');
      };
      // The lag rules live in a tooltip on the "?" — hover shows it on a
      // desktop, a tap is the only way in on a phone.
      const lagHelp = document.getElementById('lagHelp');
      lagHelp.onclick = () => lagHelp.classList.toggle('open');
      lagHelp.onblur = () => lagHelp.classList.remove('open');
      document.getElementById('diffEasyBtn').onclick = () => this.startMatch('easy');
      document.getElementById('diffMediumBtn').onclick = () => this.startMatch('medium');
      document.getElementById('diffHardBtn').onclick = () => this.startMatch('hard');
      document.getElementById('diffProBtn').onclick = () => this.startMatch('pro');
      document.getElementById('exitBtn').onclick = this.exitToMenu.bind(this);
      document.getElementById('msgMenuBtn').onclick = this.exitToMenu.bind(this);
      document.getElementById('rematchBtn').onclick =
        () => this.startMatch(this.matchManager.difficulty);
      document.getElementById('playAgainBtn').onclick = this.rackAgain.bind(this);
      document.getElementById('tableSnookerBtn').onclick = () => this.setTableMode('snooker');
      document.getElementById('tableBilliardsBtn').onclick = () => this.setTableMode('billiards');
      document.getElementById('gameEightBtn').onclick = () => this.setMatchGame('8ball');
      document.getElementById('gameNineBtn').onclick = () => this.setMatchGame('9ball');
      document.getElementById('ghostBtn').onclick = this.showGhostBall.bind(this);
      // Aim trainer, retired in favour of the ghost mark above — it graded the
      // line rather than showing it, and the grade was never accurate enough.
      // document.getElementById('trainerBtn').onclick = this.toggleTrainer.bind(this);
      document.getElementById('coachBtn').onclick = this.toggleAdvice.bind(this);
      document.getElementById('coachClose').onclick = this.hideAdvice.bind(this);

      // Coach panel state. Not to be confused with `this.coach`, which is the
      // post-shot critic that explains a miss after the table settles — this
      // one advises BEFORE the shot, on demand.
      this.adviceOpen = false;

      // Aim trainer (retired): sight the pot yourself; the dot up top graded
      // the line.
      // this.trainer = false;
      // this._trainerShot = null;
      // this._trainerBall = null;
      // this._trainerCooldown = 0;
      document.getElementById('parallelBtn').onclick = this.toggleParallelAim.bind(this);
      // The "show me why" boxes for the dots. They live in the cue drawer and
      // only appear when Parallel Aim and the cue stick are both on — see
      // syncParallelSettings.
      for (const [id, option] of [['paTraceChk', 'showTrace'], ['paLinkChk', 'showLink']]){
        const chk = document.getElementById(id);
        chk.addEventListener('change', () => this.parallelAim.setOption(option, chk.checked));
      }

      /* IRL sight view (retired): the orbit camera pinned at head height behind
         the cue ball with a human-eye FOV, mimicking being down on the shot.
         Parallel Aim took over its button slot and the V key.
      this.sightView = false;
      this.sightStance = 0.35;  // 0 = chin on the cue, 1 = standing upright
      this._savedView = null;
      document.getElementById('sightBtn').onclick = this.toggleSightView.bind(this);
      game.renderer.domElement.addEventListener('wheel', evt => {
        if (!this.sightView || this.freeCam.enabled) return;
        evt.preventDefault();
        evt.stopImmediatePropagation(); // the wheel is stance height, not zoom
        this.sightStance = Math.min(1, Math.max(0,
          this.sightStance - Math.sign(evt.deltaY) * 0.07));
        this.applySightStance();
      }, { passive: false, capture: true });
      */

      document.getElementById('modeBtn').onclick = this.toggleMode.bind(this);
      document.getElementById('freecamBtn').onclick = this.toggleFreeCam.bind(this);
      document.getElementById('placeBallBtn').onclick = this.togglePlaceCam.bind(this);
      document.getElementById('cueBtn').onclick = this.toggleCueMode.bind(this);
      document.getElementById('cueLineChk').onchange = evt => this.setGuideLine(evt.target.checked);
      document.getElementById('objLineChk').onchange = evt => this.setTargetLine(evt.target.checked);
      document.getElementById('manualAimChk').onchange = evt => this.setManualCue(evt.target.checked);
      document.getElementById('cuePanelToggle').onclick = this.toggleCuePanelDrawer.bind(this);
      // "How to play" opens the manual as a modal; close via the ×, a tap on the
      // dark backdrop, or Esc (handled in keydown).
      document.getElementById('helpBtn').onclick = this.openHelp.bind(this);
      document.getElementById('helpClose').onclick = this.closeHelp.bind(this);
      document.getElementById('helpModal').addEventListener('click', evt => {
        if (evt.target.id === 'helpModal') this.closeHelp();
      });
      // Phones don't have room for the open cue drawer — start it closed.
      if (window.matchMedia('(max-width: 600px)').matches){
        this.toggleCuePanelDrawer();
      }
      document.addEventListener( 'keydown', this.keydown.bind(this));
      document.addEventListener( 'keyup', this.keyup.bind(this));
      document.addEventListener( 'click', this.onClick.bind(this));

      document.getElementById('lineBtn').onclick = this.toggleAimLine.bind(this);
      document.getElementById('recommendBtn').onclick = this.recommendShot.bind(this);
      document.getElementById('cancelBtn').onclick = this.cancelCharge.bind(this);
      this.bindHoldRepeat('aimLeftBtn', () => this.adjustAim(1, false));
      this.bindHoldRepeat('aimRightBtn', () => this.adjustAim(-1, false));
      this.bindHoldRepeat('pitchUpBtn', () => this.adjustPitch(1, false));
      this.bindHoldRepeat('pitchDownBtn', () => this.adjustPitch(-1, false));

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

    /* ---------- The flying cameras ---------- */

    /** May the camera fly right now? Free look is an inspection tool — it
        touches nothing — so the answer is yes in every mode and on either
        player's turn, balls rolling or not. The only bar is a stroke that is
        already being thrown. */
    canEnterFreeCam(){
      if (this.state !== 'playing' && this.state !== 'watching' &&
          this.state !== 'cleared') return false;
      return !this.charging && !this.cueStick.pulling;
    }

    /** May the cue ball be picked up and put down by hand? Free practice: any
        time it is at rest. A match: only holding ball in hand after a foul, or
        placing for your own break. This is the one rule the flying cameras
        answer to — where the camera goes is nobody's business. */
    canPlaceCueBall(){
      const cue = this.game.cueball;
      if (!cue.onTable || !cue.isSleeping || this.charging) return false;
      if (this.matchManager.active) return this.matchManager.playerPlacing;
      return this.state === 'playing';
    }

    /** Hand the camera to FreeCam in `mode` and swap the aiming HUD for the
        fly pad. Shared by free look, ball placement and the setup drawer. */
    enterCam(mode){
      /* Flying and a pinned eye-level camera don't mix — step out of the sight
         view, and step back into it when the camera comes home. (Retired.)
      if (!this.freeCam.enabled){
        this._sightBeforeCam = this.sightView;
        if (this.sightView) this.toggleSightView();
      }
      */
      // Parallel aim needs no such handling: there's no shot to read while the
      // camera is flying, so its dots go down on their own and come back when
      // the camera lands.
      this.aimAssist.clear();
      this.freeCam.enable(mode);
      // A 9-ball break is placed behind the head string; otherwise anywhere.
      this.freeCam.setBounds(this.matchManager.placementBounds());
      this.ui.show('freecamControls');
      // The aim pad, spin pad and cue panel all belong to a shot you aren't
      // taking right now — and the fly pad sits where the spin pad does.
      this.ui.hide('mobileControls');
      this.ui.hide('spinControl');
      this.ui.hide('cuePanel');
    }

    /** Give the camera back: FreeCam restores the view you flew away from and
        the aiming HUD comes back with it. */
    exitCam(){
      this.freeCam.disable();
      this.freeCam.setBounds(null);
      this.ui.hide('freecamControls');
      this.ui.show('mobileControls');
      this.ui.show('spinControl');
      if (this.cueStick.enabled) this.ui.show('cuePanel');
      // Retired with sight view:
      // if (this._sightBeforeCam && !this.sightView) this.toggleSightView();
      // this._sightBeforeCam = false;
    }

    /** Land the camera, whichever mode is flying it — the Esc key's door, and
        the one every mode change goes through on its way out. */
    leaveCam(){
      if (this.placeMode){ this.exitPlaceMode(); return; }
      // Manual cue IS the flying camera; it is left by its own checkbox.
      if (this.cueStick.manualActive) return;
      if (!this.freeCam.enabled) return;
      this.exitCam();
      this.refreshCamButtons();
      this.ui.log(this.canShoot ? 'Camera back on the shot — line it up'
                                : 'Camera back on the table');
    }

    /** Keep the two camera buttons showing what the camera is actually doing. */
    refreshCamButtons(){
      const fc = this.freeCam;
      const looking = fc.enabled && fc.mode === 'inspect';
      const placing = fc.enabled && fc.mode === 'place';
      const look = document.getElementById('freecamBtn');
      look.textContent = looking ? 'Exit Cam' : 'Free Cam';
      look.classList.toggle('active', looking);
      const place = document.getElementById('placeBallBtn');
      place.textContent = placing ? 'Done Placing' : 'Place Ball';
      place.classList.toggle('active', placing);
    }

    /** Free look: fly anywhere, in any mode, on either player's turn — walk
        round the table while the AI is down on its shot, or while the balls
        are still rolling. Nothing on the cloth can be touched from here, so
        there is nothing to confirm: exit and you are back on your shot. */
    toggleFreeCam(){
      const fc = this.freeCam;
      if (fc.enabled){
        // The setup drawer and manual cue own the camera outright — leave them
        // by their own door rather than stacking a second mode on top.
        if (this.placeMode){ this.exitPlaceMode(); return; }
        if (this.cueStick.manualActive){
          this.ui.log('Manual cue owns the camera — untick it in Cue settings to go back');
          return;
        }
        // Mid-placement: put the ball down but stay up in the air.
        if (fc.mode === 'place'){
          fc.mode = 'inspect';
          this.refreshCamButtons();
          this.ui.log('Cue ball placed — still flying, F or Esc to come back');
          return;
        }
        this.leaveCam();
        return;
      }
      if (!this.canEnterFreeCam()){
        if (this.charging || this.cueStick.pulling){
          this.ui.log('Finish or cancel the shot before flying off');
        }
        return;
      }
      this.enterCam('inspect');
      this.refreshCamButtons();
      this.ui.log('Free cam — WASD/arrows or the pad to fly, drag to look around');
      this.ui.log('F or Esc brings you back to the shot you left');
    }

    /** Ball in hand: the same flying camera, but the cue ball comes with you.
        Drag it wherever you want it and exit to confirm. Only offered when
        the rules actually allow the ball to be moved. */
    togglePlaceCam(){
      const fc = this.freeCam;
      if (this.placeMode){ this.exitPlaceMode(); return; }
      if (this.cueStick.manualActive){
        this.ui.log('Manual cue is already flying — drag the cue ball from there');
        return;
      }
      if (fc.enabled && fc.mode === 'place'){
        this.leaveCam();
        return;
      }
      if (!this.canPlaceCueBall()){
        this.ui.log(this.matchManager.active
          ? 'The cue ball only moves with ball in hand, or when placing your break'
          : 'Wait for the cue ball to settle');
        return;
      }
      // Already up in the air on a look-around: just pick the ball up.
      if (fc.enabled){
        fc.mode = 'place';
        fc.setBounds(this.matchManager.placementBounds());
      } else {
        this.enterCam('place');
      }
      this.refreshCamButtons();
      this.ui.log('Ball in hand — drag the cue ball where you want it, then exit to confirm');
    }

    /** Tap-and-hold a nudge button to repeat `action`, mirroring arrow-key
        auto-repeat (used by the fine-aim and camera-tilt buttons). */
    bindHoldRepeat(btnId, action){
      const btn = document.getElementById(btnId);
      if (!btn) return;
      let interval = null;
      const start = evt => {
        evt.preventDefault();
        action();
        interval = setInterval(action, 60);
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

    /** Everything is loaded — offer the mode menu. */
    showPlayBtn(){
      this.ui.show('mainMenu');
    }

    /** Is the shot being lined up right now a break? Only a break may reach
        past 100% power — it is the one stroke you throw your whole body into. */
    get breakShot(){
      const mm = this.matchManager;
      if (mm.active){
        return mm.phase === 'play' && mm.isBreak && mm.turn === 'player';
      }
      return this.practiceMode === 'rack' && this.breakPending;
    }

    /** Is `who` about to break with the timed bar armed? The AI breaks too, so
        this takes a side rather than assuming the player's turn — but only the
        player's break puts the meter on screen. */
    timedBreakFor(who){
      if (!this.timedBreak) return false;
      const mm = this.matchManager;
      if (mm.active) return mm.phase === 'play' && mm.isBreak && mm.turn === who;
      return who === 'player' && this.practiceMode === 'rack' && this.breakPending;
    }

    get timedBreakArmed(){
      return this.timedBreakFor('player');
    }

    /** Timed break on/off. Takes effect on the next break — flipping it mid-rack
        does nothing until there is a rack to break. */
    toggleTimedBreak(){
      this.timedBreak = !this.timedBreak;
      document.getElementById('timedBtn').classList.toggle('active', this.timedBreak);
      if (this.timedBreak){
        this.ui.log('Timed break on — stop the needle in the zones: ' +
                    'blue 100%, yellow 135%, orange 165%, red 200%');
        this.ui.log('Miss them all and the break is a flat 100%, so it is a bet');
      } else {
        this.ui.log('Timed break off — breaks go back to the plain 150% bar');
      }
      // update() re-arms the bar's scale and zones on the next frame.
    }

    /* ---------- The AI's break meter ---------- */

    /** Put the timed-break meter up for the AI and start it sweeping. The AI
        plays the same bar you do rather than having a power picked for it off
        screen, so its break is something you watch happen. `at` is the point
        on the bar its needle is going to stop at. */
    showAIBreakMeter(at){
      this.aiMeter = { at, locked: false, prev: 0, started: false };
      const bar = this.ui.strengthBar;
      bar.max = BREAK_TIMED_SCALE;
      bar.zones = BREAK_ZONES;
      bar.owner = 'AI';
      bar.auto = true;
      bar.visible = true; // resets the needle to 0 and the sweep to rising
    }

    /** Stop the needle dead on the AI's number. */
    lockAIBreakMeter(){
      const m = this.aiMeter;
      if (!m || m.locked) return;
      m.locked = true;
      const bar = this.ui.strengthBar;
      bar.auto = false;
      bar.strength = m.at * bar.max;
    }

    /** Watch the sweep for the moment it passes through the AI's number, so the
        needle genuinely stops there instead of teleporting onto it. Driven from
        update() every frame the meter is up — polling it only once the AI is
        ready would compare against a stale position and lock early. */
    updateAIBreakMeter(){
      const m = this.aiMeter;
      if (!m || m.locked) return;
      const p = this.ui.strengthBar.progress;
      // Crossed its number this frame, sweeping either way.
      if (m.started && ((m.prev <= m.at && p >= m.at) || (m.prev >= m.at && p <= m.at))){
        this.lockAIBreakMeter();
        return;
      }
      m.prev = p;
      m.started = true; // one full frame of travel before a crossing can count
    }

    get aiMeterLocked(){
      return !!this.aiMeter && this.aiMeter.locked;
    }

    hideAIBreakMeter(){
      if (!this.aiMeter) return;
      this.aiMeter = null;
      const bar = this.ui.strengthBar;
      bar.visible = false;
      bar.auto = true;
      bar.owner = null;
    }

    get canShoot(){
      return this.state === 'playing' && this.game.cueball.onTable &&
             this.game.cueball.isSleeping &&
             (!this.freeCam.enabled || (this.cueStick.manualActive && !this.placeMode)) &&
             this.cueStick.state !== 'striking' &&
             !(this.matchManager.active && this.matchManager.shotActive);
    }

    /** True while the AI is down on the cue ball. Its stick drives the spin
        pad through those frames — the same red unreachable zone you get — so
        the player's stick must leave the pad alone. */
    get aiAddressing(){
      const mm = this.matchManager;
      return !!(mm && mm.ai && mm.ai.addressing);
    }

    /** Manual-cue mode: hardcore IRL aiming. The camera stops orbiting the
        cue ball and flies free (same controls as ball setup), while the cue
        stick itself is aimed by hand — walk around the table, line the stick
        up, stroke it to shoot. */
    setManualCue(on){
      const cs = this.cueStick;
      const chk = document.getElementById('manualAimChk');
      if (chk.checked !== on) chk.checked = on;
      if (cs.manualAim === on) return;
      cs.manualAim = on;
      if (on){
        // The stick keeps the aim you had; the camera is now yours.
        cs.aimAngle = this.game.controls.getAzimuthalAngle();
        this.enterCam('manual');
        this.refreshCamButtons();
        this.ui.log('Manual cue — fly with WASD/E/Q or the pad, drag empty space to look. ' +
                    'Grab the stick: slide sideways to swing the aim, pull back for power, release to shoot.');
      } else {
        // The setup drawer outranks manual cue and keeps the camera flying.
        if (this.placeMode){
          this.freeCam.mode = 'setup';
        } else if (this.freeCam.enabled){
          this.exitCam();
          // The stick carried the aim while it was yours — hand that angle
          // back to the camera rather than reverting to the old one.
          this.aimAlong(cs.aimAngle);
          this.refreshCamButtons();
        }
        this.ui.log('Manual cue off — camera aims again');
      }
    }

    /** Toggle cue-stick mode: aim and shoot with the stick itself (drag it
        back and release), with its own line settings and cue elevation. */
    toggleCueMode(){
      const btn = document.getElementById('cueBtn');
      this.cueStick.setEnabled(!this.cueStick.enabled);
      this.syncParallelSettings();
      if (this.cueStick.enabled){
        this.ui.show('cuePanel');
        btn.classList.add('active');
        this.ui.log('Cue stick — grab the stick, pull back and release to shoot');
      } else {
        if (this.cueStick.manualAim) this.setManualCue(false);
        this.ui.hide('cuePanel');
        btn.classList.remove('active');
        this.ui.log('Cue stick mode off');
      }
    }

    /** Parallel aiming, as two dots and nothing else: one on the object ball,
        one radius from its centre pointing straight AWAY from the pocket — the
        patch that has to be struck — and one on the cue ball, the same radius
        laid the opposite way round its own centre, the patch that has to
        arrive there. Bring the two together and the ball drops.

        It reads the pot off your current aim exactly as the ghost mark does,
        so both features always describe the same shot. Unlike the ghost mark
        it stays up: this is a mode you shoot underneath, not a flash you sight
        onto and lose.

        A plain toggle, and deliberately so. It used to refuse to switch on
        without a pot in front of you, borrowed from the ghost mark — but that
        only makes sense for a one-press flash, where a dead press produces
        nothing ever. This is a live overlay that already goes quiet and comes
        back on its own as you swing between balls, so refusing to arm it in
        the very state it handles by itself was just an obstacle. Now it always
        switches on and the dots turn up when there is something to mark. */
    toggleParallelAim(){
      const btn = document.getElementById('parallelBtn');

      if (this.parallelAim.enabled){
        this.stopParallelAim();
        this.ui.log('Parallel aim off');
        return;
      }

      const marked = this.parallelAim.enable();
      btn.classList.add('active');
      this.syncParallelSettings();
      this.ui.log(marked
        ? 'Parallel aim — bring the two dots together to pot. They stay up until you switch them off'
        : 'Parallel aim on — the dots appear as soon as you line up a pot');
    }

    /** Mode off and button dark. Shared by the toggle and by leaving the
        table, which must not leave a lit button behind. */
    stopParallelAim(){
      this.parallelAim.disable();
      document.getElementById('parallelBtn').classList.remove('active');
      this.syncParallelSettings();
    }

    /** The dots' working belongs to the cue drawer, so it can only be on show
        when that drawer is. Both toggles call this. */
    syncParallelSettings(){
      const on = this.parallelAim.enabled && this.cueStick.enabled;
      this.ui[on ? 'show' : 'hide']('parallelSettings');
    }

    /* ---------- IRL sight view (retired) ----------
       Replaced by Parallel Aim above, which took over its button and the V key.
       It locked the orbit camera at head height behind the cue ball, looking
       down the aim line with a human-eye FOV (~32° vertical, about what a
       monitor subtends at arm's length — so cut angles read the same as they do
       at a real table). Horizontal drag still swung the aim (your feet stepping
       around the shot); the scroll wheel raised/lowered the stance between
       chin-on-the-cue and standing.

    toggleSightView(){
      const btn = document.getElementById('sightBtn');
      const cam = this.game.camera;
      const c = this.game.controls;
      if (!this.sightView){
        if (this.freeCam.enabled){
          this.ui.log('Land the camera first — sight view stands you behind the cue ball');
          return;
        }
        this.sightView = true;
        this._savedView = {
          fov: cam.fov,
          minD: c.minDistance, maxD: c.maxDistance,
          minP: c.minPolarAngle, maxP: c.maxPolarAngle,
          zoom: c.enableZoom, pan: c.enablePan
        };
        c.enableZoom = false;
        c.enablePan = false;
        this.applySightStance();
        cam.fov = 32;
        cam.updateProjectionMatrix();
        btn.classList.add('active');
        this.ui.log('Sight view — scroll to get down on the shot, drag sideways to step around it');
      } else {
        this.sightView = false;
        const s = this._savedView;
        cam.fov = s.fov;
        cam.updateProjectionMatrix();
        c.minDistance = s.minD; c.maxDistance = s.maxD;
        c.minPolarAngle = s.minP; c.maxPolarAngle = s.maxP;
        c.enableZoom = s.zoom; c.enablePan = s.pan;
        btn.classList.remove('active');
        this.ui.log('Sight view off');
      }
    }

    Pinned the orbit distance/polar so the eye sat where a player's head would
    for the current stance: low = eye just above the cue looking down its
    length, high = standing over the shot.

    applySightStance(){
      const t = this.sightStance;
      const h  = 0.12 + 0.48 * t;  // eye height above the cue ball (m)
      const dh = 0.90 - 0.40 * t;  // eye distance behind it (m)
      const dist = Math.hypot(h, dh);
      const c = this.game.controls;
      c.minDistance = c.maxDistance = dist;
      c.minPolarAngle = c.maxPolarAngle = Math.acos(h / dist);
    }
    ---------- end of retired sight view ---------- */

    /** Expand/collapse the cue-settings drawer (header stays tappable). */
    toggleCuePanelDrawer(){
      const panel = document.getElementById('cuePanel');
      const collapsed = panel.classList.toggle('collapsed');
      document.getElementById('cuePanelArrow').innerHTML = collapsed ? '&#9656;' : '&#9662;';
    }

    /** Open the manual modal (translucent backdrop + scrollable card). */
    openHelp(){
      this.ui.show('helpModal');
    }

    /** Close the manual modal. */
    closeHelp(){
      this.ui.hide('helpModal');
    }

    setGuideLine(value){
      this.game.cueball.showGuideLine = value;
      const chk = document.getElementById('cueLineChk');
      if (chk.checked !== value) chk.checked = value;
      this.ui.log(`Cue-ball line ${value ? 'on' : 'off'}`);
    }

    setTargetLine(value){
      this.game.cueball.showTargetLine = value;
      this.aimAssist.setVisible(value);
      const chk = document.getElementById('objLineChk');
      if (chk.checked !== value) chk.checked = value;
      this.ui.log(`Object-ball line ${value ? 'on' : 'off'}`);
    }

    toggleMode(){
      const next = this.game.mode === 'snooker' ? 'billiards' : 'snooker';
      this.setTableMode(next);
      this.ui.log(next === 'billiards'
        ? 'Billiards mode — wide pockets, blue cloth'
        : 'Heyball mode — tight pockets');
    }

    /** Switch the table type, keeping the practice toggle and the main-menu
        picker in agreement whichever one was used. */
    setTableMode(mode){
      this.game.setMode(mode);
      this.aimAssist.clear();
      document.getElementById('modeBtn').textContent = mode === 'snooker' ? 'Heyball' : 'Billiards';
      document.getElementById('tableSnookerBtn').classList.toggle('active', mode === 'snooker');
      document.getElementById('tableBilliardsBtn').classList.toggle('active', mode === 'billiards');
    }

    /** Which game the next match plays. The chooser buttons and the
        difficulty menu's heading follow it. */
    setMatchGame(id){
      this.matchGame = id;
      document.getElementById('gameEightBtn').classList.toggle('active', id === '8ball');
      document.getElementById('gameNineBtn').classList.toggle('active', id === '9ball');
      document.querySelector('#difficultyMenu h1').textContent =
        id === '9ball' ? '9-ball · AI difficulty' : 'AI difficulty';
    }

    /** Clean slate shared by every mode. `setup` is 'rack' for a full rack of
        `rules` (an EightBallRules when none is given) or 'empty' for a bare
        table you populate yourself. */
    resetTable(setup = 'rack', rules = null){
      if (this.placeMode) this.exitPlaceMode();
      if (this.templatesOpen) this.closeTemplates();
      this.leaveCam();
      this.matchManager.abort();
      this.breakPending = false;
      if (setup === 'empty'){
        this.rules = null;
        this.game.clearTable();
        this.ballsOnTable = [];
      } else {
        this.rules = rules || new EightBallRules();
        // A fresh, legal, differently-ordered rack each time.
        this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
        this.ballsOnTable = this.rules.ids.slice();
      }
      this.refreshStrip();
      this.ui.strengthBar.hint = null;
      this.spinControl.setSpin(0, 0); // centre-ball each new rack
      this.aimAssist.clear();
      // Re-assert the aim lines from their checkboxes. A browser can restore the
      // (unticked) checkbox state across a reload while the cue ball's own flags
      // start back at their `true` defaults — without this they disagree, and
      // the lines show even though the boxes read off.
      this.setGuideLine(document.getElementById('cueLineChk').checked);
      this.setTargetLine(document.getElementById('objLineChk').checked);
      this.charging = false;
      this.coach = null;
      this.hideAdvice();
      this.recaptureLesson(); // fresh checkpoint for the new layout
      this.ui.hideMessage();
      this.ui.hide('mainMenu');
      this.ui.hide('difficultyMenu');
      this.ui.hide('cancelBtn');
      if (this.cueStick.enabled) this.ui.show('cuePanel');
    }

    /** Free Practice from the main menu: start on a bare table. Add balls from
        the catalogue, or hit "Play 8-ball" to rack a full pyramid. */
    startPractice(){
      this.resetTable('empty');
      this.practiceMode = 'sandbox';
      this.state = 'playing';
      this.ui.showPracticeHud();
      this.ui.log('Empty table — tap "Balls" to set up a shot, or "Play 8-ball" / "Play 9-ball" to rack.');
      trackAction('practice');
    }

    /** Rack `rules` and break as usual — the shared path behind the Play
        8-ball and Play 9-ball buttons. */
    rackGame(rules){
      this.resetTable('rack', rules);
      this.practiceGame = rules.id;
      this.practiceMode = 'rack';
      this.breakPending = true;
      this.state = 'playing';
      this.ui.showPracticeHud();
      this.ui.log(rules.id === '9ball'
        ? '9-ball racked — 1 at the front, 9 in the middle. Break, then run them in order'
        : '8-ball racked (fresh WPA order) — line up your break!');
      this.ui.log(this.timedBreak
        ? 'Timed break: stop the needle in the zones — up to 200%'
        : 'Break shot: the power bar opens up to 150%');
      trackAction('practice');
    }

    rack8Ball(){ this.rackGame(new EightBallRules()); }

    rack9Ball(){ this.rackGame(new NineBallRules()); }

    /** "Play again" on the cleared banner: the same game, freshly racked. */
    rackAgain(){
      this.rackGame(this.practiceGame === '9ball' ? new NineBallRules() : new EightBallRules());
    }

    startMatch(difficulty){
      const rules = this.matchGame === '9ball' ? new NineBallRules() : new EightBallRules();
      this.resetTable('rack', rules);
      this.ui.showMatchHud();
      // Lag for the break like the pros, unless you'd rather always go first.
      this.matchManager.start(difficulty,
        document.getElementById('lagChk').checked, rules); // sets state via setTurn
      trackAction('match');
    }

    /** Sweep every ball off the table (leaving a blank sandbox), without
        leaving the current camera/setup mode. */
    emptyTable(){
      if (this.state !== 'playing' || this.matchManager.active) return;
      this.cancelCharge();
      this.game.clearTable();
      this.practiceMode = 'sandbox';
      this.ballsOnTable = [];
      this.rules = null;
      this.refreshStrip();
      this.recaptureLesson();
      this.aimAssist.clear();
      if (this.placeMode) this.refreshCatalog();
      this.ui.log('Table cleared');
    }

    /* ---------- Ball setup (catalogue drawer + place-any-ball camera) ---------- */

    toggleCatalog(){
      if (this.placeMode) this.exitPlaceMode();
      else this.enterPlaceMode();
    }

    /** Enter ball-setup mode: free-fly camera, drag ANY ball, and a catalogue
        drawer to summon or remove balls. Practice only. */
    enterPlaceMode(){
      if (this.state !== 'playing' || this.charging || this.matchManager.active) return;
      if (this.templatesOpen) this.closeTemplates();
      this.hideAdvice();
      this.placeMode = true;
      // Fold a plain flying camera into this richer mode rather than nesting;
      // enterCam keeps the view if one is already up.
      this.enterCam('setup');
      this.refreshCamButtons();
      this.buildCatalog();
      this.ui.show('ballCatalog');
      this.ui.hide('helpBtn'); // the drawer owns the top corner while open
      document.getElementById('catalogBtn').classList.add('active');
      this.ui.log('Ball setup — tap a ball to add it, drag any ball to place it, fly with the pad.');
    }

    exitPlaceMode(){
      if (!this.placeMode) return;
      this.placeMode = false;
      this.exitCam();
      this.ui.hide('ballCatalog');
      this.ui.show('helpBtn');
      // Manual-cue mode keeps the free camera; hand it straight back.
      if (this.cueStick.manualActive) this.enterCam('manual');
      this.refreshCamButtons();
      document.getElementById('catalogBtn').classList.remove('active');
      this.recaptureLesson(); // the arranged table is the new checkpoint
      this.ui.log('Ball setup done');
    }

    /** Build the catalogue thumbnails once (cue ball + 1–15), then sync which
        ones are on the table. */
    buildCatalog(){
      const grid = document.getElementById('catalogGrid');
      if (!grid.childElementCount){
        for (let id = 0; id <= 15; id++){
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'catalogItem';
          btn.dataset.id = id;
          btn.innerHTML = id === 0
            ? '<span class="cueThumb"></span><span class="catLabel">Cue</span>'
            : `<img src="/assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false"><span class="catLabel">${id}</span>`;
          btn.onclick = () => this.toggleCatalogBall(id);
          grid.appendChild(btn);
        }
      }
      this.refreshCatalog();
    }

    /** Highlight the balls currently on the table in the catalogue. */
    refreshCatalog(){
      const grid = document.getElementById('catalogGrid');
      if (!grid.childElementCount) return;
      for (const btn of grid.children){
        const ball = this.game.balls.find(b => b.id === +btn.dataset.id);
        btn.classList.toggle('active', !!ball && ball.onTable);
      }
    }

    /** Keep the 9-ball box matching the table. In a match the manager owns
        it (it knows whose turn it is); in practice it is the rack alone. */
    refreshStrip(){
      if (this.matchManager.active && this.matchManager.rules){
        this.matchManager.updateHud();
        return;
      }
      this.renderNineHud(null);
    }

    /** Draw the 9-ball box for the table as it stands. `players` is null in
        practice (no name tabs) or { active, status, lag } in a match; during
        the lag nothing is racked, so the rack row stays down. Any table that
        isn't 9-ball hides the box. */
    renderNineHud(players){
      if (!this.rules || this.rules.id !== '9ball'){
        this.strip.hide();
        return;
      }
      const table = tableView(this.game.balls);
      this.strip.setPlayers(players);
      this.strip.showBalls(!(players && players.lag));
      this.strip.render(table, this.rules.lowest(table));
      this.strip.show();
    }

    /** Put a potted ball back on the foot spot (9-ball's respot of the 9
        after a foul) and count it as on the table again. */
    respot(id){
      this.game.spotBall(id);
      if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
      this.refreshStrip();
      if (this.placeMode) this.refreshCatalog();
    }

    /** Add the tapped ball to the table (at a free spot) or take it back off. */
    toggleCatalogBall(id){
      const ball = this.game.balls.find(b => b.id === id);
      if (!ball) return;
      const name = id === 0 ? 'Cue ball' : `${id} ball`;
      if (ball.onTable){
        ball.removeFromTable();
        if (id !== 0) this.ballsOnTable = this.ballsOnTable.filter(n => n !== id);
        this.ui.log(`${name} removed`);
      } else {
        const spot = this.game.freeSpot();
        ball.placeAt(spot.x, spot.z);
        if (id !== 0 && !this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
        this.ui.log(`${name} added — drag it where you want it`);
      }
      this.recaptureLesson(); // custom layout becomes the new checkpoint
      this.refreshCatalog();
    }

    /* ---------- Practice templates (preset ball layouts) ---------- */

    toggleTemplates(){
      if (this.templatesOpen) this.closeTemplates();
      else this.openTemplates();
    }

    openTemplates(){
      if (this.state !== 'playing' || this.matchManager.active) return;
      if (this.placeMode) this.exitPlaceMode();
      this.hideAdvice(); // both drawers own the same slot beside the column
      this.buildTemplates();
      this.templatesOpen = true;
      this.ui.show('templatesMenu');
      this.ui.hide('helpBtn');
      document.getElementById('templatesBtn').classList.add('active');
    }

    closeTemplates(){
      if (!this.templatesOpen) return;
      this.templatesOpen = false;
      this.ui.hide('templatesMenu');
      this.ui.show('helpBtn');
      document.getElementById('templatesBtn').classList.remove('active');
    }

    /** Build the template cards once (preview SVG + name + description). */
    buildTemplates(){
      const list = document.getElementById('templateList');
      if (list.childElementCount) return;
      for (const t of TEMPLATES){
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'templateCard';
        card.innerHTML =
          `<span class="tplPreview">${templateSVG(t)}</span>` +
          `<span class="tplText"><span class="tplName">${t.name}</span>` +
          `<span class="tplDesc">${t.desc}</span></span>`;
        card.onclick = () => this.applyTemplate(t);
        list.appendChild(card);
      }
    }

    /** Wipe the table and lay out the chosen template, ready to shoot. */
    applyTemplate(t){
      if (this.state !== 'playing' || this.matchManager.active) return;
      this.cancelCharge();
      this.game.clearTable();
      this.game.cueball.placeAt(t.cue.x, t.cue.z);
      this.ballsOnTable = [];
      for (const b of t.balls){
        const ball = this.game.balls.find(x => x.id === b.id);
        if (!ball) continue;
        ball.placeAt(b.x, b.z);
        if (!this.ballsOnTable.includes(b.id)) this.ballsOnTable.push(b.id);
      }
      this.practiceMode = 'sandbox';
      this.rules = null;
      this.refreshStrip();
      this.spinControl.setSpin(0, 0);
      this.aimAssist.clear();
      this.recaptureLesson();       // checkpoint the fresh layout
      this.closeTemplates();
      this.ui.log(`Template: ${t.name}${this.lessonActive ? ' — lesson mode on' : ''}`);
    }

    /* ---------- Lesson mode ---------- */

    toggleLesson(){
      this.lessonMode = !this.lessonMode;
      document.getElementById('lessonBtn').classList.toggle('active', this.lessonMode);
      this.recaptureLesson();
      if (this.lessonMode && !this.lessonActive){
        this.ui.log('Lesson mode on — it kicks in once there are balls to pot');
      } else {
        this.ui.log(this.lessonMode ? 'Lesson mode on — pot, or the table rewinds'
                                     : 'Lesson mode off');
      }
    }

    /** Lesson mode enforces whenever there are balls to pot in free practice. */
    updateLessonActive(){
      const active = this.lessonMode && !this.matchManager.active &&
                     this.state === 'playing' && this.ballsOnTable.length > 0;
      if (active && !this.lessonSnapshot) this.lessonSnapshot = this.captureState();
      if (!active){ this.lessonSnapshot = null; this.lessonPending = false; }
      this.lessonActive = active;
    }

    /** Drop the checkpoint and snapshot the layout anew — after any deliberate
        change (rack, template, ball added/moved, or toggling lesson mode). */
    recaptureLesson(){
      this.lessonSnapshot = null;
      this.updateLessonActive();
    }

    /** Positions of the cue ball and every on-table object ball, to rewind to. */
    captureState(){
      const cue = this.game.cueball.mesh.position;
      const balls = this.game.balls
        .filter(b => b.id !== 0 && b.onTable && !b.fallen)
        .map(b => ({ id: b.id, x: b.mesh.position.x, z: b.mesh.position.z }));
      return { cue: { x: cue.x, z: cue.z }, balls };
    }

    restoreState(s){
      this.game.clearTable();
      this.game.cueball.placeAt(s.cue.x, s.cue.z);
      this.ballsOnTable = [];
      for (const b of s.balls){
        const ball = this.game.balls.find(x => x.id === b.id);
        if (!ball) continue;
        ball.placeAt(b.x, b.z);
        this.ballsOnTable.push(b.id);
      }
      this.spinControl.setSpin(0, 0);
      this.aimAssist.clear();
      this.coach = null;
      // Undo a mid-shot "cleared" banner if the rewound shot had emptied a rack.
      if (this.state === 'cleared'){ this.state = 'playing'; this.ui.hideMessage(); }
      this.refreshStrip();
    }

    /** After a lesson shot settles, keep the table (a ball dropped) or rewind
        it to the snapshot (missed or scratched). */
    updateLesson(dt){
      if (!this.lessonPending) return;
      if (this.lessonSettle > 0){ this.lessonSettle -= dt; return; }
      const settled = this.game.cueball.isSleeping &&
        this.game.balls.every(b => b.fallen || b.isSleeping);
      if (!settled) return;

      this.lessonPending = false;
      // 9-ball: the order is part of the lesson — the lowest ball at the
      // strike had to be the first thing the cue ball touched.
      const wrongBall = this.lessonLowest !== null &&
                        this.game.cueball.firstContactId !== this.lessonLowest;
      const success = this.lessonPotted > 0 && !this.lessonScratch && !wrongBall;
      if (success){
        if (this.ballsOnTable.length === 0 || this.state === 'cleared'){
          this.lessonSnapshot = null;
          this.lessonActive = false;
          this.ui.log('Lesson complete — all balls potted!');
        } else {
          this.lessonSnapshot = this.captureState();
          this.ui.log('Potted — keep going.');
        }
      } else {
        const why = this.lessonScratch ? 'Scratch — back to the start.'
                  : wrongBall ? `Wrong ball first — the ${this.lessonLowest} was on. Table rewound.`
                  : 'Missed — table rewound, try again.';
        this.restoreState(this.lessonSnapshot);
        this.ui.log(why);
      }
    }

    exitToMenu(){
      if (this.placeMode) this.exitPlaceMode();
      if (this.templatesOpen) this.closeTemplates();
      if (this.cueStick.manualAim) this.setManualCue(false);
      this.leaveCam();
      // if (this.sightView) this.toggleSightView(); // retired with sight view
      this.stopParallelAim();
      this.matchManager.abort();
      this.cancelCharge();
      this.hideAdvice();
      this.aimAssist.clear();
      this.coach = null;
      this.rules = null;
      this.strip.hide();
      this.state = 'notstarted';
      this.ui.hideAllHud();
      this.ui.show('mainMenu');
    }

    keydown( evt ){
      // Esc closes the manual modal first, whatever else is going on.
      if (evt.code === 'Escape' && !document.getElementById('helpModal').classList.contains('hide')){
        this.closeHelp();
        return;
      }
      if (evt.code === 'KeyF'){
        evt.preventDefault();
        this.toggleFreeCam();
        return;
      }
      if (evt.code === 'KeyP'){
        evt.preventDefault();
        this.togglePlaceCam();
        return;
      }
      if (evt.code === 'KeyM'){
        const muted = !this.game.sound.muted;
        this.game.sound.setMuted(muted);
        this.ui.log(muted ? 'Sound off' : 'Sound on');
        return;
      }
      if (this.freeCam.enabled){
        if (evt.code === 'Escape'){
          // In manual-cue mode the free cam IS the mode — Esc doesn't exit it.
          this.leaveCam();
          return;
        }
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
        case 'ArrowUp':
          evt.preventDefault();
          this.adjustPitch(1, evt.shiftKey);
          break;
        case 'ArrowDown':
          evt.preventDefault();
          this.adjustPitch(-1, evt.shiftKey);
          break;
        case 'KeyT':
          this.toggleAimLine();
          break;
        case 'KeyC':
          this.toggleCueMode();
          break;
        case 'KeyA':
          this.recommendShot();
          break;
        case 'KeyK':
          this.toggleAdvice();
          break;
        case 'KeyG':
          this.showGhostBall();
          break;
        case 'KeyV':
          this.toggleParallelAim();
          break;
        case 'KeyL':
          this.toggleLesson();
          break;
        case 'KeyB':
          this.toggleTimedBreak();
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
      this.setTargetLine(!this.game.cueball.showTargetLine);
    }

    /** Flash the ghost cue ball at the contact point for the pot you're lining
        up on the ball you're facing, then let it fade. No lines, no aim snap,
        no commentary — just the mark, so working out the stroke stays yours.
        The pocket is read off your current aim (see AimAssist.findIntended),
        so it marks the pot you're attempting rather than the best one going.

        Nothing to show means nothing appears — the ball isn't pottable from
        here. The button flashes red so a dead press still feels answered. */
    showGhostBall(){
      const btn = document.getElementById('ghostBtn');
      const deny = () => {
        btn.classList.remove('deny');
        void btn.offsetWidth; // reflow, so a repeat press replays the flash
        btn.classList.add('deny');
      };

      if (!this.canShoot) return deny();

      const ball = this.aimedBall();
      if (!ball) return deny();

      const angle = this.game.aimAngle();
      const shot = this.aimAssist.findIntended(
        ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
      if (!shot) return deny();

      this.ghostBall.show(shot);
    }

    /* ---------- Aim trainer (retired) ----------
       Replaced by the ghost mark above: grading the line with a coloured dot
       told you "warmer / colder" without ever telling you where the line was,
       and the grading itself leaned on a best-pot guess that often picked a
       different pocket than the one being aimed at.

    toggleTrainer(){
      this.trainer = !this.trainer;
      const btn = document.getElementById('trainerBtn');
      btn.classList.toggle('active', this.trainer);
      if (this.trainer){
        this.ui.log('Aim trainer on — line up a pot, the dot goes green on the right line');
      } else {
        this.ui.hide('trainerDot');
        this.ui.log('Aim trainer off');
      }
      this._trainerBall = null;
      this._trainerShot = null;
    }

    updateTrainer(dt){
      if (!this.trainer) return;
      const dot = document.getElementById('trainerDot');
      if (!this.canShoot){
        dot.classList.add('hide');
        return;
      }
      dot.classList.remove('hide');

      // Re-derive the shot only when the faced ball changes (or periodically —
      // the cue ball may have been repositioned with ball in hand).
      const ball = this.aimedBall();
      this._trainerCooldown -= dt;
      if (ball !== this._trainerBall || this._trainerCooldown <= 0){
        this._trainerBall = ball;
        this._trainerShot = ball ? this.aimAssist.findBest([ball]) : null;
        this._trainerCooldown = 0.25;
      }

      const shot = this._trainerShot;
      let cls = 'trainer-none'; // no makeable pot on this ball
      if (shot){
        const angle = this.game.aimAngle();
        const fx = -Math.sin(angle), fz = -Math.cos(angle);
        const cos = Math.max(-1, Math.min(1, fx * shot.aimDir.x + fz * shot.aimDir.z));
        const off = Math.acos(cos) * 180 / Math.PI;
        cls = off < 0.6 ? 'trainer-on' : (off < 3 ? 'trainer-near' : 'trainer-off');
      }
      if (!dot.classList.contains(cls)){
        dot.className = cls; // also clears 'hide'
      }
    }
    ---------- end of retired aim trainer ---------- */

    onClick( evt ){
      if (this.state !== 'playing' || this.freeCam.enabled) return;
      // Ignore clicks on UI elements
      if (evt.target.closest('button') || evt.target.closest('#helpModal') || evt.target.closest('.gamelog') || evt.target.closest('#spinControl')) return;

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

      // In cue-stick mode the stick's own drag is the trigger, not the ball —
      // except on a timed break, where power comes off the meter instead of
      // the backswing, so the ball is once again what starts the shot. (The
      // stick still plays the stroke; it just mirrors the meter.)
      if (this.cueStick.enabled && !this.timedBreakArmed) return;

      if (raycaster.intersectObject( this.game.cueball.mesh ).length > 0){
        this.startCharge();
      }
    }

    startCharge(){
      this.charging = true;
      this.ui.strengthBar.auto = true;
      this.ui.strengthBar.visible = true;
      this.ui.show('cancelBtn');
    }

    /** Rotate the aim (camera around the cue ball) by a small, precise step. */
    adjustAim(direction, fine){
      if (!this.canShoot) return;
      const step = (fine ? AIM_STEP_FINE : AIM_STEP) * direction;
      // Manual cue: the stick is the aim, the camera stays where you put it.
      if (this.cueStick.manualActive){
        this.cueStick.aimAngle += step;
        return;
      }
      const camera = this.game.camera;
      const target = this.game.controls.target;
      const offset = camera.position.clone().sub(target);
      offset.applyAxisAngle(Y_AXIS, step);
      camera.position.copy(target).add(offset);
      this.game.controls.update();
    }

    /** Tilt the orbit camera up or down about the cue ball — the vertical
        partner to adjustAim. It changes the elevation you view the shot from
        (the polar angle) while leaving the aim direction (azimuth) untouched,
        so the shot line holds steady as you raise or lower your eye. */
    adjustPitch(direction, fine){
      if (!this.canShoot) return;
      // Manual cue / free cam fly the camera by hand — there's no orbit to tilt.
      if (this.freeCam.enabled) return;
      const step = (fine ? PITCH_STEP_FINE : PITCH_STEP) * direction;
      const controls = this.game.controls;
      const camera = this.game.camera;
      const target = controls.target;
      const offset = camera.position.clone().sub(target);
      const radius = offset.length();
      if (radius < 1e-6) return;
      // Preserve azimuth from the current offset (recomputing it after the tilt
      // would be undefined at the pole); only the polar angle moves. Up (+1)
      // raises the vantage toward top-down, down (-1) flattens it toward eye
      // level, both clamped to the orbit's own polar limits (never below the
      // cloth). Small floor keeps the reconstructed azimuth well-defined.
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

    /** Swing the aim onto an absolute table-plane yaw, the same angle
        `Game.aimAngle()` reports back. Manual cue: the stick carries it;
        otherwise the camera does, orbiting the cue ball at its current
        height and distance. */
    aimAlong(theta){
      if (this.cueStick.manualActive){
        this.cueStick.aimAngle = theta;
        return;
      }
      const camera = this.game.camera;
      const controls = this.game.controls;
      // Pivot about the cue ball itself, and re-point the orbit target at it
      // *now* rather than leaving that to the render loop's next frame. The aim
      // that the cue stick and Game.aimAngle read is getAzimuthalAngle(), i.e.
      // the camera measured against controls.target — so a stale target (the
      // table centre left over from a fresh rack) reports an angle several
      // degrees off the one just asked for until a frame catches up, and in any
      // path where that catch-up frame is delayed or skipped it stays off.
      // Setting the target here snaps the aim to `theta` immediately and every
      // time — which is what the lag needs, opening dead straight.
      const pivot = this.game.cueball.onTable
        ? this.game.cueball.mesh.position : controls.target.clone();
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

    /** Ball closest to the current aim direction (smallest angular offset).
        In a match, only the player's legal targets count — the aim helper
        won't recommend the opponent's balls or an early 8. */
    aimedBall(){
      const cue = this.game.cueball;
      const angle = this.game.aimAngle();
      const fx = -Math.sin(angle), fz = -Math.cos(angle);

      const legal = this.matchManager.active
        ? this.matchManager.targetsFor('player')
        : this.practiceTargets();

      let best = null, bestDot = -Infinity;
      for (const ball of legal){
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

    /* ---------- Coach: what a pro would do from here ---------- */

    /** The shooter's legal balls and the opponent's, so every suggestion the
        advisor makes already respects the foul rules the match enforces. Free
        practice has no opponent, so there is nothing to defend against and
        every ball on the bed is fair game. */
    adviceContext(){
        const mm = this.matchManager;
        if (mm.active){
            return {
                targets: mm.targetsFor('player'),
                opponents: mm.targetsFor('ai'),
                tableOpen: mm.isBreak,
                matchPlay: true,
                nextFor: ball => mm.nextFor('player', ball),
                rules: mm.rules,
            };
        }
        return {
            targets: this.practiceTargets(),
            opponents: [],
            tableOpen: false,
            matchPlay: false,
            nextFor: ball => this.practiceNextFor(ball),
            rules: this.rules,
        };
    }

    /** The balls free practice counts as targets: everything on the bed in
        the sandbox or an 8-ball run-out, only the lowest in 9-ball — so the
        A key, ghost ball, parallel aim and coach all point at the ball the
        game says is next. */
    practiceTargets(){
      const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen);
      if (!this.rules) return balls;
      const ids = this.rules.practiceTargets(tableView(this.game.balls));
      return balls.filter(b => ids.includes(b.id));
    }

    /** What is on after `ball` drops — where the coach plays position to. */
    practiceNextFor(ball){
      const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen && b !== ball);
      if (!this.rules) return balls;
      const ids = this.rules.practiceNextTargets(tableView(this.game.balls), ball.id);
      return balls.filter(b => ids.includes(b.id));
    }

    toggleAdvice(){
        if (this.adviceOpen) this.hideAdvice();
        else this.showAdvice();
    }

    /** Work out the best play and show it — in words, and drawn on the cloth.
        Deliberately does NOT touch your aim: that's what `A` is for. */
    showAdvice(){
        if (!this.canShoot){
            this.ui.log(this.matchManager.active && this.matchManager.turn === 'ai'
                ? 'Coach: wait until the AI has finished its shot'
                : 'Coach: wait for the table to settle');
            return;
        }

        if (this.templatesOpen) this.closeTemplates();

        // A lag has no target ball, so the shot brain has nothing to say —
        // the only thing being judged is pace.
        if (this.matchManager.active && this.matchManager.phase === 'lag'){
          this.showAdviceText('Lag: this one is all pace.',
            'Straight up the table, off the far cushion and back. Around 30% ' +
            'power is the length of the table and back — too soft and you die ' +
            'short, too hard and you come off the near rail and lose ground. ' +
            'Keep it your side of the middle and off the side cushions.');
          return;
        }

        const advice = this.advisor.advise(this.adviceContext());
        this.adviceOpen = true;
        document.getElementById('coachBtn').classList.add('active');
        this.ui.show('coachPanel');
        document.getElementById('coachHeadline').textContent = advice.headline;
        document.getElementById('coachDetail').textContent = advice.detail;

        const meta = document.getElementById('coachMeta');
        meta.innerHTML = '';
        const chip = (text, cls) => {
            const s = document.createElement('span');
            s.textContent = text;
            if (cls) s.className = cls;
            meta.appendChild(s);
        };
        if (advice.confidence){
            chip({ good: 'high percentage', fair: 'makeable', risky: 'risky' }[advice.confidence],
                 advice.confidence);
        }
        if (advice.power !== undefined) chip(`power ~${Math.round(advice.power * 100)}%`);
        if (advice.spinY) chip(this.advisor.spinLabel(advice.spinY));

        // A pot is yours to find: the coach names the ball, the pocket and the
        // cut, but drawing the line would just be the A key with extra steps.
        // Everything else — safeties, kicks — is about where the balls finish,
        // which you can't sight down a cue, so those get drawn.
        if (advice.kind === 'pot') this.aimAssist.clear();
        else this.aimAssist.drawAdvice(advice);
    }

    /** Open the coach panel on a plain headline + detail, with no shot drawn
        on the cloth (the advisor fills in the chips for real shots). */
    showAdviceText(headline, detail){
        this.adviceOpen = true;
        document.getElementById('coachBtn').classList.add('active');
        this.ui.show('coachPanel');
        document.getElementById('coachHeadline').textContent = headline;
        document.getElementById('coachDetail').textContent = detail;
        document.getElementById('coachMeta').innerHTML = '';
        this.aimAssist.clear();
    }

    hideAdvice(){
        if (!this.adviceOpen) return;
        this.adviceOpen = false;
        document.getElementById('coachBtn').classList.remove('active');
        this.ui.hide('coachPanel');
        this.aimAssist.clear();
    }

    /** Find the best pot for the ball being aimed at and snap the aim onto
        it. In 9-ball the search goes further: it also picks the tip position
        and pace for the leave on the next ball, and moves the spin dot. */
    recommendShot(){
      if (!this.canShoot) return;

      const ball = this.aimedBall();
      if (!ball) return;

      const shot = this.aimAssist.recommend(ball);
      if (!shot){
        this.ui.log(`No pot for the ${ball.id} ball, not even a bank — aim near another ball`);
        return;
      }

      const rules = this.matchManager.active ? this.matchManager.rules : this.rules;
      if (rules && rules.id === '9ball'){
        this.startPositionAssist(shot);
        return;
      }

      this.aimAlong(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
      this.ui.strengthBar.hint = shot.power;

      this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
    }

    /** 9-ball: run the shadow-simulation search for `shot` over the next
        frames. A repeat press while it works is ignored. */
    startPositionAssist(shot){
      if (this.positionSearch && !this.positionSearch.done) return;
      const ctx = this.adviceContext();
      this.positionSearch = new PositionSearch(this.game, shot, ctx.nextFor(shot.ball), ctx.rules);
      this.ui.log(`Working out the position on the ${shot.ball.id}…`);
    }

    /** The search has finished: aim, dot, one line. Without a potting
        candidate fall back to the plain recommendation, centre ball. */
    finishPositionAssist(){
      const s = this.positionSearch;
      this.positionSearch = null;
      const best = s.best;
      if (!best){
        const shot = s.shot;
        this.aimAlong(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
        this.spinControl.setSpin(0, 0);
        this.ui.strengthBar.hint = shot.power;
        this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%, centre ball (no position found)`);
        return;
      }
      this.aimAlong(Math.atan2(-best.aimDir.x, -best.aimDir.z));
      this.spinControl.setSpin(best.x, best.y);
      this.ui.strengthBar.hint = best.power;
      // The finalists were re-run a tenth soft and a tenth hard. When one of
      // those misses or leaves nothing, the pace is the whole shot — say so.
      const fragile = v => typeof v === 'number' && v <= -0.29;
      const pace = fragile(best.soft) && fragile(best.hard) ? ' — pace-critical, hit the tick'
                 : fragile(best.hard) ? ' — no harder than the tick'
                 : fragile(best.soft) ? ' — no softer than the tick' : '';
      this.ui.log(`${best.label} — cut ${best.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                  this.advisor.tipLabel(best.x, best.y) + pace);
    }

    /** The Stop preset means a dead stop, not merely centre ball. Over the
        approach the cloth turns a sliding cue ball into a rolling one, so
        arriving with no spin at all takes just enough draw to cancel that —
        the same erosion the advisor's leave model uses, worked out here where
        the pace is finally known. */
    applyStunDraw(strength){
      const cue = this.game.cueball;
      const hit = cue.sweepFirst(cue.forward.x, cue.forward.z);
      if (!hit) return;
      const v0 = (strength / Ball.MASS) * SETTLE;
      const vcSq = v0 * v0 - A * hit.t;
      if (vcSq <= 0.04) return;
      const vc = Math.sqrt(vcSq);
      const erode = SLIP_DECEL * hit.t / Math.max(0.2, v0 * vc);
      const y = Math.max(-1, -erode / TIP_K);
      cue.setSpin(0, y);
      this.ui.log(`Stop shot — ${this.advisor.spinLabel(y)} so the cue ball arrives dead at this pace`);
    }

    releaseShot(){
      if (!this.charging) return;
      this.charging = false;
      this.ui.strengthBar.visible = false;
      this.ui.hide('cancelBtn');
      // A timed break scores by which zone the needle stopped in, not by how
      // far along the bar it got — every zone pays its flat power, so a
      // mistimed break is still a break.
      const zone = this.ui.strengthBar.zone;
      const strength = zone ? zone.power * MAX_IMPULSE : this.ui.strengthBar.strength;
      if (zone){
        const pct = Math.round(zone.power * 100);
        this.ui.log(zone.label ? `${zone.label}! Break at ${pct}%`
                               : `Mistimed — break at ${pct}%`);
      }
      if (this.cueStick.enabled){
        // The stick plays the stroke and fires at the moment of tip contact.
        this.cueStick.strikeFromCharge(strength);
      } else {
        this.fireShot(strength, 0);
      }
    }

    /** Actually strike the cue ball (called directly, or by the cue stick at
        the end of its stroke animation). */
    fireShot(strength, elevation = 0){
      this.hideAdvice(); // the advice was for the position you just left
      this.aimAssist.clear();
      this.ghostBall.clear();
      // The dots go down with the shot but the mode stays on — they come back
      // on the next position, which is the point of leaving them switched on.
      this.parallelAim.hide();
      this.breakPending = false; // the rack has been hit; back to normal power
      this.ui.strengthBar.hint = null; // the assist's pace was for this shot
      if (this.spinControl.stun) this.applyStunDraw(strength);
      this.game.strikeCueball(strength, elevation);
      // Practice: recentre the cue-ball spin for the next shot, the way the
      // match resets the pad at the start of every turn. (Spin was already
      // consumed by the strike above.) In a match the turn logic owns this.
      if (!this.matchManager.active) this.spinControl.setSpin(0, 0);
      // Lesson mode watches this shot to decide keep-or-rewind once it settles.
      if (this.lessonActive){
        this.lessonPending = true;
        this.lessonPotted = 0;
        this.lessonScratch = false;
        this.lessonSettle = 0.35; // let the cue ball actually get moving first
        this.lessonLowest = this.rules && this.rules.id === '9ball'
          ? this.rules.lowest(tableView(this.game.balls)) : null;
      }
      // Watch this shot and coach a near-miss when the table settles.
      this.coach = { firstBall: null, minDist: Infinity };
      if (this.matchManager.active) this.matchManager.onShotFired('player');
    }

    /** Shot coach: after a miss, work out whether it was pace or angle and
        say so. Tracks the first object ball hit, matches its departure line
        to the nearest pocket, and judges the outcome once the table settles.
        Stays silent unless the player was clearly going for a pocket. */
    updateShotCoach(){
      const c = this.coach;
      const balls = this.game.balls;

      if (!c.firstBall){
        for (const ball of balls){
          if (ball.id === 0 || ball.fallen) continue;
          const v = ball.rigidBody.velocity;
          const sp = Math.hypot(v.x, v.z);
          if (sp < 0.05) continue;

          const start = { x: ball.rigidBody.position.x, z: ball.rigidBody.position.z };
          const dir = { x: v.x / sp, z: v.z / sp };
          // Which pocket was this heading for? Only coach a clear attempt.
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
          if (!target){ this.coach = null; return; }
          c.firstBall = ball;
          c.start = start;
          c.dir = dir;
          c.target = target;
          break;
        }
        if (!c.firstBall) return;
      }

      const ball = c.firstBall;
      if (ball.fallen){ this.coach = null; return; } // potted — the log says so already

      const p = ball.rigidBody.position;
      const d = Math.hypot(p.x - c.target.T.x, p.z - c.target.T.z);
      if (d < c.minDist) c.minDist = d;

      if (!balls.every(b => b.fallen || b.isSleeping)) return;

      // Table settled and the ball didn't drop — deliver the verdict.
      this.coach = null;
      const t = c.target;
      const name = `${ball.id} ball`;
      if (c.minDist < 0.12){
        this.ui.log(`${name} rattled the ${t.pocket.name} — try a touch less power`);
      } else if (t.ang <= 2.5){
        const travelled = Math.hypot(p.x - c.start.x, p.z - c.start.z);
        if (travelled < t.dist - 0.1){
          this.ui.log(`${name} — right line, not enough power`);
        } else {
          this.ui.log(`${name} — so close, a hair off the ${t.pocket.name}`);
        }
      } else {
        // Thicker or thinner? Compare pocket line vs departure, relative to
        // the cue ball's travel direction at impact.
        const cueDir = this.game.cueball.shotDir;
        const pocketDot = t.px * cueDir.x + t.pz * cueDir.z;
        const departDot = c.dir.x * cueDir.x + c.dir.z * cueDir.z;
        const hint = pocketDot > departDot ? 'hit it fuller' : 'hit it thinner';
        this.ui.log(`${name} missed the ${t.pocket.name} by ~${Math.round(t.ang)}° — power looked fine, ${hint}`);
      }
    }

    cancelCharge(){
      if (!this.charging) return;
      this.charging = false;
      this.ui.strengthBar.visible = false;
      this.ui.hide('cancelBtn');
    }

    whiteBallEnteredHole() {
      if (this.matchManager.active) {
        this.ui.log(this.matchManager.phase === 'lag'
          ? 'Your lag ball went down — that loses the lag'
          : 'Scratch!');
        this.matchManager.onScratch();
      } else {
        this.ui.log('Scratch! Cue ball respotted.');
      }
      if (this.lessonPending) this.lessonScratch = true;
      if (this.placeMode) this.refreshCatalog();
    }

    coloredBallEnteredHole(id) {
      if (id === undefined || id === 0) return;

      // The AI's lag ball (id -1) belongs to no rack — hand it straight to
      // the lag referee before any of the potting bookkeeping runs.
      if (id === -1) {
        if (this.matchManager.active) {
          this.ui.log("The AI's lag ball went down — that loses the lag");
          this.matchManager.onBallPotted(id);
        }
        return;
      }

      if (this.lessonPending) this.lessonPotted++;

      this.ballsOnTable = this.ballsOnTable.filter( num => num != id );

      if (this.matchManager.active) {
        this.matchManager.onBallPotted(id);
        return;
      }

      if (this.placeMode) this.refreshCatalog();
      this.refreshStrip();

      // Sandbox practice has no "clear the table" goal — you set up whatever
      // shots you like — so only a rack shows the cleared banner.
      if (this.practiceMode !== 'rack'){
        this.ui.log(`${id} ball pocketed`);
        return;
      }

      // Free practice is about clearing the whole table, whatever the game: the
      // rack HUD at the top is only a guide, not a win condition. So — unlike a
      // match — potting the 8, or an out-of-order 9, doesn't finish the run;
      // only sinking the last ball does. (Order, for 9-ball, is a lesson-mode
      // thing; here every ball on the table is a shot to make.)
      if (this.ballsOnTable.length === 0) {
        this.state = 'cleared';
        this.ui.showMessage('Table cleared!', 'Nice shooting!',
                            ['playAgainBtn', 'msgMenuBtn']);
        return;
      }

      // 9-ball still calls out which ball is "next" as part of that guide.
      if (this.rules && this.rules.id === '9ball'){
        const next = this.rules.lowest(tableView(this.game.balls));
        this.ui.log(`${id} ball pocketed — the ${next} is next`);
      } else {
        this.ui.log(`${id} ball pocketed — ${this.ballsOnTable.length} to go`);
      }
    }

    update(dt){
      // The 9-ball A key: one shadow run per frame, then the answer. A shot
      // played in the meantime makes the search moot, so it is dropped.
      if (this.positionSearch){
        if (!this.canShoot) this.positionSearch = null;
        else if (!this.positionSearch.done) this.positionSearch.step();
        else this.finishPositionAssist();
      }
      // Arm (or stand down) the extra break power before anything reads the
      // bar — the charge meter, the cue stick's drag range and the readout all
      // take their scale from it.
      // The AI's meter owns the bar outright while it is up.
      if (!this.charging && !this.aiMeter){
        const timed = this.timedBreakArmed;
        this.ui.strengthBar.max = timed ? BREAK_TIMED_SCALE
                                        : (this.breakShot ? BREAK_SCALE : 1);
        this.ui.strengthBar.zones = timed ? BREAK_ZONES : null;
      }
      this.ui.update(dt);
      // Straight after the bar has advanced, so the AI sees its lock this frame.
      this.updateAIBreakMeter();
      this.cueStick.update(dt);
      if (this.coach && this.state === 'playing') this.updateShotCoach();
      this.matchManager.update(dt);
      this.ghostBall.update(dt);
      this.parallelAim.update();
      this.updateLesson(dt);
    }
}

export { GameState };
