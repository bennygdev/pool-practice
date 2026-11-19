import { GameUI } from '../ui/GameUI.js';
import { AimAssist } from '../assist/AimAssist.js';
import { ShotLines } from '../assist/ShotLines.js';
import { GhostBall } from '../assist/GhostBall.js';
import { ParallelAim } from '../assist/ParallelAim.js';
import { ShotAdvisor } from '../assist/ShotAdvisor.js';
import { ShotCoach } from '../assist/ShotCoach.js';
import { FreeCam } from '../ui/FreeCam.js';
import { SpinControl } from '../ui/SpinControl.js';
import { CueStick } from '../ui/CueStick.js';
import { RackStrip } from '../ui/RackStrip.js';
import { CoachPanel } from '../ui/CoachPanel.js';
import { SnookerHud } from '../ui/SnookerHud.js';
import { TouchLayout } from '../ui/TouchLayout.js';
import { TouchShot } from '../ui/TouchShot.js';
import { BREAK_TIMED_SCALE, BREAK_ZONES } from '../ui/StrengthBar.js';
import { MatchManager } from '../match/MatchManager.js';
import { AIBreakMeter } from '../match/AIBreakMeter.js';
import { EightBallRules, NineBallRules, tableView } from '../match/Rules.js';
import { SnookerRules } from '../match/SnookerRules.js';
import { snookerRack, ballName, isRed, valueOf, inD } from '../match/SnookerSpec.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, BREAK_SCALE } from '../physics/tuning.js';
import { trackAction } from '../tracker.js';
import { AimControl } from './AimControl.js';
import { AimHelp } from './AimHelp.js';
import { BallSetup } from './BallSetup.js';
import { CameraModes } from './CameraModes.js';
import { Input } from './Input.js';
import { LessonMode } from './LessonMode.js';
import { Overhead } from './Overhead.js';

// Each table mode's name on screen ('snooker' is the Heyball table).
const TABLE_NAMES = { snooker: 'Heyball', billiards: 'Billiards', snooker12: 'Snooker' };
// A scratched cue ball in pool practice waits in its pocket for every ball
// to stop, but never longer than this (seconds of play), in case a ball
// never comes to rest. About three times the longest settle measured in
// this game's physics: 10.5 s after a 200% break, 9 s for a lone ball
// struck at full power.
const SCRATCH_WAIT = 30;

/**
 * The game around the table: menu, practice and match modes, racking, taking
 * the shot, pot handling and the per-frame update. Aim, the A and G keys,
 * cameras, ball setup, lesson mode and the coach live in their own modules.
 */
class GameState {
    constructor(game){
        this.game = game;
        this.ui = new GameUI();
        this.aimAssist = new AimAssist(game);
        this.shotLines = new ShotLines(game);
        this.ghostBall = new GhostBall(game);
        this.parallelAim = new ParallelAim(game);
        // Before MatchManager, whose AI uses it.
        this.advisor = new ShotAdvisor(game);
        this.freeCam = new FreeCam(game);
        game.freeCam = this.freeCam;
        this.spinControl = new SpinControl((x, y) => this.game.cueball.setSpin(x, y));
        this.cueStick = new CueStick(game, this);
        // After the cue stick, whose grab it leaves alone.
        this.overhead = new Overhead(this);
        // The snooker scoreboard and choices, before the match that uses them.
        this.snookerHud = new SnookerHud();
        this.matchManager = new MatchManager(game, this);
        // The 9-ball rack strip.
        this.strip = new RackStrip(document.getElementById('nineHud'));

        this.state = 'notstarted';  // notstarted | playing | watching | cleared | matchover
        this.charging = false;      // the power bar is filling for a shot
        this.ballsOnTable = [];
        // Rules of the current rack; null on a sandbox table.
        this.rules = null;
        // 'rack' = a game racked for a run-out; 'sandbox' = a table you set up.
        this.practiceMode = null;
        this.practiceGame = '8ball';  // what "Play again" re-racks
        this.matchGame = '8ball';     // what the next pool match plays
        this.snookerFrames = 1;       // a snooker match: best of 1, 3 or 5
        // Snooker practice with the rules (practiceMode 'snooker'): the
        // stroke being played, the break so far and the best, the cue ball
        // in hand in the D.
        this.practiceShot = null;
        this.practiceBreak = 0;
        this.practiceHigh = 0;
        this.practiceInHand = false;
        // In practice on any table: a cue ball that went in, waiting in its
        // pocket to come back, and when it went in (the physics clock,
        // world.time).
        this.cueOff = false;
        this.cueOffAt = 0;
        // Practice break still to play (unlocks the 150% bar).
        this.breakPending = false;
        // Timed break: the break's bar becomes a needle over scoring zones.
        this.timedBreak = false;

        this.aiBreakMeter = new AIBreakMeter(this.ui.strengthBar);
        this.shotCoach = new ShotCoach(game, this.aimAssist, this.ui);
        this.coachPanel = new CoachPanel(this);
        this.lesson = new LessonMode(this);
        this.ballSetup = new BallSetup(this);
        this.cameras = new CameraModes(this);
        this.aim = new AimControl(this);
        this.aimHelp = new AimHelp(this);
        // Shooting by dragging the power bar on a touch screen, which the
        // touch layout switches on.
        this.touchShot = new TouchShot(this);
        // Before Input, which asks whether the touch layout is on.
        this.touch = new TouchLayout(this);
        this.input = new Input(this);
    }

    /** Everything has loaded: offer the main menu. */
    showMainMenu(){
        this.ui.show('mainMenu');
    }

    get placeMode(){
        return this.ballSetup.placeMode;
    }

    get canShoot(){
        const cue = this.game.cueball;
        return this.state === 'playing' && cue.onTable && cue.isSleeping &&
               (!this.freeCam.enabled || (this.cueStick.manualActive && !this.placeMode)) &&
               // Placing balls from above (Place Ball, Ball Setup).
               !this.overhead.placing &&
               this.cueStick.state !== 'striking' &&
               !(this.matchManager.active && this.matchManager.shotActive) &&
               // Snooker practice judges each stroke once every ball stops.
               !this.practiceShot;
    }

    /** The AI is down on the cue ball (its stick owns the spin pad then). */
    get aiAddressing(){
        const mm = this.matchManager;
        return !!(mm && mm.ai && mm.ai.addressing);
    }

    /* ---------- The break ---------- */

    /** Is the shot being lined up a break? Only a break may go past 100%. */
    get breakShot(){
        const mm = this.matchManager;
        if (mm.active) return mm.phase === 'play' && mm.isBreak && mm.turn === 'player';
        return this.practiceMode === 'rack' && this.breakPending;
    }

    /** Is `who` about to break on the timed meter? Never on the snooker
        table, which has no power break. */
    timedBreakFor(who){
        if (!this.timedBreak || this.game.onSnooker) return false;
        const mm = this.matchManager;
        if (mm.active) return mm.phase === 'play' && mm.isBreak && mm.turn === who;
        return who === 'player' && this.practiceMode === 'rack' && this.breakPending;
    }

    get timedBreakArmed(){
        return this.timedBreakFor('player');
    }

    /** Takes effect on the next break; update() re-arms the bar. Nothing
        on the snooker table, whose free practice has no break to time. */
    toggleTimedBreak(){
        if (this.game.onSnooker) return;
        this.timedBreak = !this.timedBreak;
        document.getElementById('timedBtn').classList.toggle('active', this.timedBreak);
        if (this.timedBreak){
            this.ui.log('Timed break on — stop the needle in the zones: ' +
                        'blue 100%, yellow 135%, orange 165%, red 200%');
            this.ui.log('Miss them all and the break is a flat 100%, so it is a bet');
        } else {
            this.ui.log('Timed break off — breaks go back to the plain 150% bar');
        }
    }

    /** Perfect or random rack (Game.rack). Takes effect on the next rack. */
    toggleRandomRack(){
        const random = this.game.randomRack = !this.game.randomRack;
        const btn = document.getElementById('rackBtn');
        btn.classList.toggle('active', random);
        btn.textContent = random ? 'Random Rack' : 'Perfect Rack';
        if (this.game.onSnooker){
            this.ui.log(random
                ? 'Random rack from the next rack: each red a hair off its spot, the colours exactly on theirs'
                : 'Perfect rack from the next rack: every red exactly on its spot');
            return;
        }
        this.ui.log(random
            ? 'Random rack from the next rack — each ball a hair off its spot, so no two breaks spread alike'
            : 'Perfect rack from the next rack — every ball exactly on its spot');
    }

    /* ---------- Toggles ---------- */

    /** Cue-stick mode: drag the stick back and release to shoot. */
    toggleCueMode(){
        const btn = document.getElementById('cueBtn');
        this.cueStick.setEnabled(!this.cueStick.enabled);
        this.syncParallelSettings();
        // The cue settings widen the sidebar, and the overhead view fits
        // the table clear of it.
        this.overhead.needsFit = true;
        if (this.cueStick.enabled){
            this.ui.show('cuePanel');
            btn.classList.add('active');
            this.ui.log('Cue stick — grab the stick, pull back and release to shoot');
        } else {
            if (this.cueStick.manualAim) this.cameras.setManualCue(false);
            this.ui.hide('cuePanel');
            btn.classList.remove('active');
            this.ui.log('Cue stick mode off');
        }
    }

    /** Parallel aim on/off. With no pot lined up, the dots wait for one. */
    toggleParallelAim(){
        if (this.parallelAim.enabled){
            this.stopParallelAim();
            this.ui.log('Parallel aim off');
            return;
        }
        const marked = this.parallelAim.enable();
        document.getElementById('parallelBtn').classList.add('active');
        this.syncParallelSettings();
        this.ui.log(marked
            ? 'Parallel aim — bring the two dots together to pot. They stay up until you switch them off'
            : 'Parallel aim on — the dots appear as soon as you line up a pot');
    }

    stopParallelAim(){
        this.parallelAim.disable();
        document.getElementById('parallelBtn').classList.remove('active');
        this.syncParallelSettings();
    }

    /** The dots' overlay options live in the cue drawer, so they show only
        when both modes are on. */
    syncParallelSettings(){
        const on = this.parallelAim.enabled && this.cueStick.enabled;
        this.ui[on ? 'show' : 'hide']('parallelSettings');
    }

    setGuideLine(value){
        this.game.cueball.showGuideLine = value;
        const chk = document.getElementById('cueLineChk');
        if (chk.checked !== value) chk.checked = value;
        this.ui.log(`Cue-ball line ${value ? 'on' : 'off'}`);
    }

    setTargetLine(value){
        this.game.cueball.showTargetLine = value;
        this.shotLines.setVisible(value);
        const chk = document.getElementById('objLineChk');
        if (chk.checked !== value) chk.checked = value;
        this.ui.log(`Object-ball line ${value ? 'on' : 'off'}`);
    }

    toggleAimLine(){
        this.setTargetLine(!this.game.cueball.showTargetLine);
    }

    /** The sidebar's table button swaps between the two pool tables, which
        share their balls and size; on the snooker table it goes to Heyball
        (the snooker table is picked on the start menu). */
    toggleMode(){
        const next = this.game.mode === 'snooker' ? 'billiards' : 'snooker';
        this.setTableMode(next);
        this.ui.log(next === 'billiards'
            ? 'Billiards mode — wide pockets, blue cloth'
            : 'Heyball mode — tight pockets');
    }

    /** Switch table type, keeping the practice button and menu picker in
        sync. To or from the snooker table the balls are a new set, so free
        practice starts again on the new table (which also sets the
        buttons). */
    setTableMode(mode){
        const wasSnooker = this.game.onSnooker;
        this.game.setMode(mode);
        // Practice with the snooker rules belongs to the snooker table.
        if (!this.game.onSnooker && this.practiceMode === 'snooker') this.practiceMode = null;
        this.shotLines.clear();
        document.getElementById('modeBtn').textContent = TABLE_NAMES[this.game.mode];
        document.getElementById('tableSnookerBtn').classList.toggle('active', mode === 'snooker');
        document.getElementById('tableBilliardsBtn').classList.toggle('active', mode === 'billiards');
        document.getElementById('tableSnooker12Btn').classList.toggle('active', Table.isSnooker(mode));
        if (this.game.onSnooker !== wasSnooker && this.state !== 'notstarted') this.startPractice();
        else this.syncTableButtons();
    }

    /* ---------- The snooker table ----------
       The one place that decides what the 12 ft snooker table offers
       (Game.onSnooker): which buttons show, and which pool-only actions
       refuse there. */

    /** The buttons for the table in play: on the snooker table the pool
        games (8-ball, 9-ball, the timed break) hide (body.snookerTable in
        the CSS), Templates offers the snooker drills, Play 8-ball becomes
        Rack Snooker, and the match menu offers only Snooker, with the
        frames choice. The
        snooker-only buttons are marked chosen only while that table is in
        play. */
    syncTableButtons(){
        const snooker = this.game.onSnooker;
        document.body.classList.toggle('snookerTable', snooker);
        document.getElementById('playBtn').textContent = snooker ? 'Rack Snooker' : 'Play 8-ball';
        document.getElementById('gameSnookerBtn').classList.toggle('active', snooker);
        for (const n of [1, 3, 5]){
            document.getElementById(`frames${n}Btn`).classList.toggle('active', snooker && this.snookerFrames === n);
        }
        document.querySelector('#difficultyMenu h1').textContent = snooker ? 'Snooker · AI difficulty'
            : this.matchGame === '9ball' ? '9-ball · AI difficulty' : 'AI difficulty';
    }

    /** A snooker match's length: best of `n` frames. */
    setSnookerFrames(n){
        this.snookerFrames = n;
        this.syncTableButtons();
    }

    /** Where the player may put the cue ball: the match's limits (the D in
        snooker, behind the head string on a 9-ball break). Practice puts it
        anywhere, as after any stroke: in snooker the cue ball in hand after
        an in-off may leave the D, and is then no longer in hand
        (practiceCueInHand). */
    placementBounds(){
        if (this.matchManager.active) return this.matchManager.placementBounds();
        return null;
    }

    /** Snooker practice: the stroke is played from hand (the rack, or after
        an in-off) and the cue ball is still in the D. Put outside it, the
        cue ball is a ball on the table, as after any other stroke. */
    practiceCueInHand(){
        const cue = this.game.cueball;
        return !!this.practiceInHand && cue.onTable && !cue.fallen
            && inD(cue.mesh.position.x, cue.mesh.position.z, 1e-6);
    }

    /** True, with a line in the log, when the snooker table is in play and
        `what` is for the pool tables only (its button is hidden there; this
        catches every other way in). */
    poolOnly(what){
        if (!this.game.onSnooker) return false;
        this.ui.log(`${what}: pool tables only for now`);
        return true;
    }

    /** The practice buttons, as the table in play has them. */
    showPracticeHud(){
        this.ui.showPracticeHud();
        this.syncTableButtons();
        this.renderSnookerPractice();
    }

    /* ---------- Clearing up ----------
       Three clear-ups, each owning its own case: forgetBalls (the balls are
       about to be replaced: drop every reference to them and change nothing
       else on screen), resetTable (a fresh table for a game or practice)
       and exitToMenu (leaving play for the menu). */

    /** The balls are about to be replaced (Game.replaceBalls): let go of
        everything that holds the old ones. */
    forgetBalls(){
        this.ballSetup.exitPlaceMode(true);
        this.ballSetup.closeTemplates();
        this.freeCam.dragBall = null;
        this.freeCam.ballPointer = null;
        this.overhead.cancelPress();
        this.matchManager.abort();
        this.cancelCharge();
        this.aimHelp.search = null;
        this.coachPanel.hide();
        this.shotLines.clear();
        this.ghostBall.clear();
        this.parallelAim.hide();
        this.shotCoach.reset();
        this.lesson.snapshot = null;
        this.lesson.pending = false;
        this.ballsOnTable = [];
        this.rules = null;
    }

    /** Which game the next match plays. */
    setMatchGame(id){
        this.matchGame = id;
        document.getElementById('gameEightBtn').classList.toggle('active', id === '8ball');
        document.getElementById('gameNineBtn').classList.toggle('active', id === '9ball');
        document.querySelector('#difficultyMenu h1').textContent =
            id === '9ball' ? '9-ball · AI difficulty' : 'AI difficulty';
    }

    /* ---------- Starting and leaving ---------- */

    /** Clean slate shared by every mode: `setup` 'rack' racks `rules` (8-ball
        by default), 'snooker' racks the snooker table's balls as a frame
        starts, or lays out `layout` (see startSnookerPractice), with no
        rules yet; 'empty' leaves a bare table. */
    resetTable(setup = 'rack', rules = null, layout = null){
        this.ballSetup.exitPlaceMode();
        this.ballSetup.closeTemplates();
        this.cameras.leave();
        this.matchManager.abort();
        this.breakPending = false;
        this.practiceShot = null;
        this.practiceBreak = 0;
        this.practiceHigh = 0;
        this.practiceInHand = false;
        this.cueOff = false;
        // The snooker rack needs the snooker balls: a pool table is left bare.
        if (setup === 'empty' || (setup === 'snooker' && !this.game.onSnooker)){
            this.rules = null;
            this.game.clearTable();
            this.ballsOnTable = [];
        } else if (setup === 'snooker' && layout){
            this.rules = null;
            this.placeSnookerLayout(layout);
        } else if (setup === 'snooker'){
            this.rules = null;
            const rack = snookerRack(Ball.RADIUS);
            this.game.rack(rack);
            this.ballsOnTable = rack.ids.slice();
        } else {
            this.rules = rules || new EightBallRules();
            this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4, this.game.mode === 'snooker'));
            this.ballsOnTable = this.rules.ids.slice();
        }
        this.refreshStrip();
        this.ui.strengthBar.hint = null;
        this.spinControl.setSpin(0, 0);
        this.shotLines.clear();
        // The browser may restore the checkboxes unticked after a reload.
        this.setGuideLine(document.getElementById('cueLineChk').checked);
        this.setTargetLine(document.getElementById('objLineChk').checked);
        this.charging = false;
        this.shotCoach.reset();
        this.coachPanel.hide();
        this.lesson.recapture();
        this.ui.hideMessage();
        this.ui.hide('mainMenu');
        this.ui.hide('difficultyMenu');
        this.ui.hide('cancelBtn');
        if (this.cueStick.enabled) this.ui.show('cuePanel');
        // A new game may bring other banners: the overhead view refits to
        // them before its first frame (and then stays put).
        this.overhead.needsFit = true;
    }

    /** Free Practice from the main menu starts on a bare pool table, or on
        the snooker table racked. */
    startPractice(){
        this.touchShot.greet();
        if (this.game.onSnooker) return this.rackSnooker();
        this.resetTable('empty');
        this.practiceMode = 'sandbox';
        this.state = 'playing';
        this.showPracticeHud();
        // On a touch screen the practice buttons are on the right, Balls in the menu.
        this.ui.log(this.touch.enabled
            ? 'Empty table: tap 8-ball or 9-ball on the right to rack, or Balls in the Menu to set up a shot'
            : 'Empty table — tap "Balls" to set up a shot, or "Play 8-ball" / "Play 9-ball" to rack.');
        trackAction('practice');
    }

    /** Rack `rules` in free practice, ready to break. */
    rackGame(rules){
        if (this.poolOnly(rules.id === '9ball' ? 'Play 9-ball' : 'Play 8-ball')) return;
        this.resetTable('rack', rules);
        this.practiceGame = rules.id;
        this.practiceMode = 'rack';
        this.breakPending = true;
        this.state = 'playing';
        this.showPracticeHud();
        this.ui.log(rules.id === '9ball'
            ? '9-ball racked — 1 at the front, 9 in the middle. Break, then run them in order'
            : '8-ball racked (fresh WPA order) — line up your break!');
        this.ui.log(this.timedBreak
            ? 'Timed break: stop the needle in the zones — up to 200%'
            : 'Break shot: the power bar opens up to 150%');
        trackAction('practice');
    }

    /** Practice on the snooker table with the rules: the 15 reds in their
        triangle, the colours on their spots and the cue ball in hand in the
        D (the Random Rack button moves each red a hair, as for a frame). */
    rackSnooker(){
        if (!this.game.onSnooker) return;
        this.resetTable('snooker');
        this.beginSnookerPractice(true);
        this.ui.log('Snooker racked: the cue ball is in hand in the D. Pot a red, then any colour (it comes ' +
                    'back on its spot), then a red again; with the reds gone, the colours in order');
    }

    /** Snooker practice with the rules from a set position (the practice
        drills): `layout` = { cue: { x, z } or null, inHand, balls: [{ id, x,
        z }] } in the table frame of SnookerSpec.js. Each ball goes exactly
        there, the cue ball at `cue`, or in hand in the D when that is null;
        `inHand` puts a cue ball placed in the D in hand there (the
        break-off). Balls left out are off the table. */
    startSnookerPractice(layout){
        if (!this.game.onSnooker) return;
        this.resetTable('snooker', null, layout);
        this.beginSnookerPractice(!layout.cue || !!layout.inHand);
    }

    /** Lay `layout` (see startSnookerPractice) out on the table. */
    placeSnookerLayout(layout){
        const game = this.game;
        game.clearTable();
        this.ballsOnTable = [];
        for (const { id, x, z } of layout.balls){
            const ball = game.balls.find(b => b.id === id);
            if (!ball || id === 0) continue;
            ball.placeAt(x, z);
            if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
        }
        if (layout.cue) game.cueball.placeAt(layout.cue.x, layout.cue.z);
        else game.cueInD();
    }

    /** Turn on the snooker practice rules for the table as laid out: what
        is on, colours back on their spots while reds remain, the break, an
        in-off back in hand in the D (practiceShot after each stroke). */
    beginSnookerPractice(inHand){
        this.rules = new SnookerRules();
        this.practiceMode = 'snooker';
        this.practiceInHand = inHand;
        this.state = 'playing';
        this.showPracticeHud();
        // Lesson's checkpoint keeps what the practice rules say (the ball on,
        // the break, in hand), so take it again now they are on.
        this.lesson.recapture();
        trackAction('practice');
    }

    rack8Ball(){ this.rackGame(new EightBallRules()); }

    rack9Ball(){ this.rackGame(new NineBallRules()); }

    /** "Play again" on the cleared banner: the same game, freshly racked. */
    rackAgain(){
        if (this.game.onSnooker) return this.rackSnooker();
        this.rackGame(this.practiceGame === '9ball' ? new NineBallRules() : new EightBallRules());
    }

    startMatch(difficulty){
        this.touchShot.greet();
        if (this.game.onSnooker) return this.startSnookerMatch(difficulty);
        const rules = this.matchGame === '9ball' ? new NineBallRules() : new EightBallRules();
        this.resetTable('rack', rules);
        this.ui.showMatchHud();
        this.matchManager.start(difficulty, document.getElementById('lagChk').checked, rules);
        trackAction('match');
    }

    /** A snooker match against the AI, best of `snookerFrames`. */
    startSnookerMatch(difficulty){
        const rules = new SnookerRules();
        this.resetTable('snooker');
        this.rules = rules;
        this.ui.showMatchHud();
        this.matchManager.start(difficulty, document.getElementById('lagChk').checked, rules,
                                { bestOf: this.snookerFrames });
        trackAction('match');
    }

    /** Take every ball off, keeping the current camera and setup mode. */
    emptyTable(){
        if (this.state !== 'playing' || this.matchManager.active) return;
        this.cancelCharge();
        this.game.clearTable();
        this.practiceMode = 'sandbox';
        this.ballsOnTable = [];
        this.rules = null;
        this.practiceShot = null;
        this.practiceInHand = false;
        this.cueOff = false;
        this.refreshStrip();
        this.lesson.recapture();
        this.shotLines.clear();
        if (this.placeMode) this.ballSetup.refreshCatalog();
        // Every ball is off, the cue ball too: on a touch screen say where
        // to start again, as the practice buttons and Balls live apart.
        this.ui.log(this.touch.enabled
            ? 'Table cleared: tap 8-ball or 9-ball on the right to rack, or Balls in the Menu to set up a shot'
            : 'Table cleared');
    }

    exitToMenu(){
        this.ballSetup.exitPlaceMode();
        this.ballSetup.closeTemplates();
        if (this.cueStick.manualAim) this.cameras.setManualCue(false);
        this.cameras.leave();
        this.stopParallelAim();
        this.matchManager.abort();
        this.cancelCharge();
        this.coachPanel.hide();
        this.shotLines.clear();
        this.shotCoach.reset();
        this.rules = null;
        this.practiceShot = null;
        this.strip.hide();
        this.snookerHud.hide();
        this.state = 'notstarted';
        this.ui.hideAllHud();
        this.ui.show('mainMenu');
    }

    /* ---------- The 9-ball strip ---------- */

    /** Keep the strip in step with the table (the match manager owns it in a
        match). */
    refreshStrip(){
        if (this.matchManager.active && this.matchManager.rules){
            this.matchManager.updateHud();
            return;
        }
        this.renderNineHud(null);
        this.renderSnookerPractice();
    }

    /** The snooker practice scoreboard (the ball on and your break), shown
        while the practice rules are on. */
    renderSnookerPractice(){
        if (this.matchManager.active) return;
        const rules = this.rules;
        if (!rules || rules.id !== 'snooker' || this.state === 'notstarted'){
            this.snookerHud.hide();
            return;
        }
        const table = tableView(this.game.balls);
        const ids = rules.practiceTargets(table);
        const phase = rules.practicePhase(table);
        const label = phase === 'red' ? 'red' : phase === 'colour' ? 'colour' : (ids.length ? ballName(ids[0]) : 'none');
        this.snookerHud.showPractice({
            break: this.practiceBreak, high: this.practiceHigh, ballOn: { ids, label },
            redsLeft: table.filter(b => b.onTable && isRed(b.id)).length,
        });
    }

    /** `players`: null in practice, else { active, status, lag }. Hidden
        unless the table is 9-ball. */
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

    /** Put potted snooker colours back where the referee says (`list`:
        [{ id, x, z }], SnookerRules' respotAt), at rest on the cloth. */
    respotAt(list){
        for (const { id, x, z } of list){
            const ball = this.game.balls.find(b => b.id === id);
            if (!ball) continue;
            ball.placeAt(x, z);
            if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
        }
        if (list.length){
            this.refreshStrip();
            if (this.placeMode) this.ballSetup.refreshCatalog();
        }
    }

    /** Put a potted ball back on the foot spot. */
    respot(id){
        this.game.spotBall(id);
        if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
        this.refreshStrip();
        if (this.placeMode) this.ballSetup.refreshCatalog();
    }

    /* ---------- Legal balls ---------- */

    /** Legal balls for the shooter and the opponent, so suggestions respect
        the foul rules. */
    adviceContext(){
        const mm = this.matchManager;
        if (mm.active){
            return {
                targets: mm.targetsFor('player'),
                opponents: mm.targetsFor('ai'),
                // A snooker break-off is no pack to smash open.
                tableOpen: mm.snooker ? false : mm.isBreak,
                matchPlay: true,
                nextFor: ball => mm.nextFor('player', ball),
                rules: mm.rules,
            };
        }
        return {
            targets: this.practiceTargets(),
            opponents: [],
            // A fresh practice rack gets break advice too.
            tableOpen: this.practiceMode === 'rack' && this.breakPending,
            matchPlay: false,
            nextFor: ball => this.practiceNextFor(ball),
            rules: this.rules,
        };
    }

    /** Practice targets: every ball on the table, or the lowest in 9-ball. */
    practiceTargets(){
        const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen);
        if (!this.rules) return balls;
        const ids = this.rules.practiceTargets(tableView(this.game.balls));
        return balls.filter(b => ids.includes(b.id));
    }

    /** What is on after `ball` drops. */
    practiceNextFor(ball){
        const balls = this.game.balls.filter(b => b.id !== 0 && b.onTable && !b.fallen && b !== ball);
        if (!this.rules) return balls;
        const ids = this.rules.practiceNextTargets(tableView(this.game.balls), ball.id);
        return balls.filter(b => ids.includes(b.id));
    }

    /* ---------- The shot ---------- */

    /** A shot charging: the power bar fills up and down by itself (`auto`:
        Space, a timed break's needle), or follows a finger on it
        (TouchShot). releaseShot plays it, cancelCharge calls it off. */
    startCharge(auto = true){
        this.charging = true;
        this.ui.strengthBar.auto = auto;
        this.ui.strengthBar.visible = true;
        this.ui.show('cancelBtn');
    }

    cancelCharge(){
        if (!this.charging) return;
        this.charging = false;
        this.ui.strengthBar.visible = false;
        this.ui.hide('cancelBtn');
    }

    releaseShot(){
        if (!this.charging) return;
        this.charging = false;
        this.ui.strengthBar.visible = false;
        this.ui.hide('cancelBtn');
        // A timed break pays the flat power of the zone the needle stopped in.
        const zone = this.ui.strengthBar.zone;
        const strength = zone ? zone.power * MAX_IMPULSE : this.ui.strengthBar.strength;
        if (zone){
            const pct = Math.round(zone.power * 100);
            this.ui.log(zone.label ? `${zone.label}! Break at ${pct}%` : `Mistimed — break at ${pct}%`);
        }
        // The stick plays the stroke and fires when the tip lands.
        if (this.cueStick.enabled) this.cueStick.strikeFromCharge(strength);
        else this.fireShot(strength, 0);
    }

    /** Strike the cue ball, directly or at the end of the cue stick's stroke. */
    fireShot(strength, elevation = 0){
        this.coachPanel.hide();
        this.shotLines.clear();
        this.ghostBall.clear();
        this.parallelAim.hide(); // hidden, not switched off
        this.breakPending = false;
        this.ui.strengthBar.hint = null;
        this.touchShot.onShotFired();
        this.game.strikeCueball(strength, elevation);
        if (!this.matchManager.active && this.practiceMode === 'snooker' && this.rules) this.watchPracticeShot();
        // Practice recentres the spin each shot (a match does it each turn).
        if (!this.matchManager.active) this.spinControl.setSpin(0, 0);
        this.lesson.onShotFired();
        this.shotCoach.watch();
        if (this.matchManager.active) this.matchManager.onShotFired('player');
    }

    /* ---------- Pockets ---------- */

    whiteBallEnteredHole(){
        if (this.matchManager.active){
            this.ui.log(this.matchManager.phase === 'lag'
                ? 'Your lag ball went down — that loses the lag'
                : this.game.onSnooker ? 'In-off!' : 'Scratch!');
            this.matchManager.onScratch();
        } else if (this.game.onSnooker){
            // Off the table until everything stops (WhiteBall.onEnterHole).
            this.ui.log('In-off! The cue ball comes back in hand in the D');
            if (this.practiceShot) this.practiceShot.scratch = true;
            this.cueOff = true;
        } else {
            // Off the table until everything stops (WhiteBall.onEnterHole).
            this.ui.log('Scratch! The cue ball comes back on the head spot once every ball has stopped');
            this.cueOff = true;
            this.cueOffAt = this.game.world.time;
        }
        this.lesson.onScratch();
        if (this.placeMode) this.ballSetup.refreshCatalog();
    }

    coloredBallEnteredHole(id){
        if (id === undefined || id === 0) return;

        // The AI's lag ball (id -1) isn't part of any rack.
        if (id === -1){
            if (this.matchManager.active){
                this.ui.log("The AI's lag ball went down — that loses the lag");
                this.matchManager.onBallPotted(id);
            }
            return;
        }

        this.lesson.onPot();
        this.ballsOnTable = this.ballsOnTable.filter(n => n !== id);

        if (this.matchManager.active){
            this.matchManager.onBallPotted(id);
            return;
        }

        // Snooker practice with the rules: told once the stroke is over.
        if (this.practiceMode === 'snooker' && this.rules){
            if (this.practiceShot) this.practiceShot.potted.push(id);
            if (this.placeMode) this.ballSetup.refreshCatalog();
            this.refreshStrip();
            return;
        }

        if (this.placeMode) this.ballSetup.refreshCatalog();
        this.refreshStrip();

        // Only a racked game has a "cleared" banner.
        if (this.practiceMode !== 'rack'){
            // Snooker balls go by colour ("Pink pocketed").
            const name = this.game.onSnooker ? ballName(id) : `${id} ball`;
            this.ui.log(`${name[0].toUpperCase()}${name.slice(1)} pocketed`);
            return;
        }

        // In practice only the last ball ends the run, whatever the game.
        if (this.ballsOnTable.length === 0){
            this.state = 'cleared';
            this.ui.showMessage('Table cleared!', 'Nice shooting!', ['playAgainBtn', 'msgMenuBtn']);
            return;
        }

        if (this.rules && this.rules.id === '9ball'){
            const next = this.rules.lowest(tableView(this.game.balls));
            this.ui.log(`${id} ball pocketed — the ${next} is next`);
        } else {
            this.ui.log(`${id} ball pocketed — ${this.ballsOnTable.length} to go`);
        }
    }

    /* ---------- Per frame ---------- */

    update(dt){
        this.overhead.update();
        this.aimHelp.update();
        this.coachPanel.update();
        // Set the bar's range before anything reads it. The AI's meter owns
        // the bar while it is up.
        if (!this.charging && !this.aiBreakMeter.active){
            const timed = this.timedBreakArmed;
            this.ui.strengthBar.max = timed ? BREAK_TIMED_SCALE : (this.breakShot ? BREAK_SCALE : 1);
            this.ui.strengthBar.zones = timed ? BREAK_ZONES : null;
        }
        this.ui.update(dt);
        // After the bar moves, so the AI sees its lock this frame.
        this.aiBreakMeter.update();
        this.cueStick.update(dt);
        if (this.state === 'playing') this.shotCoach.update();
        this.matchManager.update(dt);
        this.updateSnookerPractice(dt);
        this.updatePoolScratch();
        this.ghostBall.update(dt);
        this.parallelAim.update();
        this.lesson.update(dt);
        this.touch.update();
        // Last, once everything that decides whether a shot can be played
        // has had its turn.
        this.touchShot.update();
    }

    /* ---------- A scratch in pool practice ---------- */

    /** A scratched cue ball waits in its pocket (WhiteBall.onEnterHole)
        until every ball has stopped, then comes back on the head spot, or
        the nearest free spot to it (Game.headSpot). Lesson mode rewinds a
        scratch itself, straight from the pocket. Should a ball never come
        to rest, the cue ball comes back after SCRATCH_WAIT seconds of play
        all the same. */
    updatePoolScratch(){
        if (!this.cueOff || this.game.onSnooker || this.matchManager.active) return;
        const game = this.game, cue = game.cueball;
        const stopped = game.balls.every(b => b.fallen || !b.onTable || b.isSleeping);
        if (!stopped && game.world.time - this.cueOffAt < SCRATCH_WAIT) return;
        if (stopped && this.lesson.pending) return;
        this.cueOff = false;
        // Ball Setup or a template may have put it back meanwhile.
        if (cue.onTable) return;
        const start = cue.startPosition, p = game.cueOnHeadSpot();
        this.ui.log(p.x === start.x && p.z === start.z ? 'The cue ball is back on the head spot'
            : 'The cue ball is back next to the head spot, as a ball is on it');
        if (this.placeMode) this.ballSetup.refreshCatalog();
    }

    /* ---------- Snooker practice with the rules ---------- */

    /** A practice stroke on the snooker table: what was on as it began. */
    watchPracticeShot(){
        // canShoot waits for the last one to be judged; should a stroke get
        // through anyway, its pots are judged with the one still waiting.
        if (this.practiceShot) return;
        const table = tableView(this.game.balls);
        this.practiceShot = {
            potted: [], scratch: false, settle: 0.6,  // let the struck balls wake first
            phase: this.rules.practicePhase(table), on: this.rules.practiceTargets(table),
        };
        this.practiceInHand = false;
    }

    /** Once every ball has stopped: the practice stroke's verdict, and a cue
        ball that went in back in hand in the D (free practice too). */
    updateSnookerPractice(dt){
        if (this.matchManager.active || !this.game.onSnooker) return;
        const shot = this.practiceShot;
        if (shot && shot.settle > 0){
            shot.settle -= dt;
            return;
        }
        if (!shot && !this.cueOff) return;
        const game = this.game;
        if (!game.balls.every(b => b.fallen || !b.onTable || b.isSleeping)) return;
        if (shot){
            this.practiceShot = null;
            if (this.rules && this.rules.id === 'snooker') this.judgePracticeShot(shot);
        }
        if (this.cueOff){
            this.cueOff = false;
            if (!game.cueball.onTable){
                game.cueInD();
                if (this.practiceMode === 'snooker' && this.rules) this.practiceInHand = true;
            }
        }
        this.refreshStrip();
    }

    /** The practice rules' answer to a stroke (SnookerRules.practiceShot):
        the colours back on their spots, then the break. A stroke counts for
        the break when the first ball hit and every ball potted were on
        (one colour, the one hit, after a red or in the sequence) and the
        cue ball stayed out of the pockets; any other stroke ends it, and
        the next visit starts on a red. */
    judgePracticeShot(shot){
        const game = this.game, rules = this.rules;
        const pots = shot.potted.filter(id => id > 0);
        const first = game.cueball.firstContactId;
        const legal = !shot.scratch && pots.length > 0 && shot.on.includes(first)
            && pots.every(id => shot.on.includes(id))
            && (shot.phase === 'red' || (pots.length === 1 && pots[0] === first));
        const names = pots.map(ballName);
        const potLine = names.length ? `${names.map((n, i) => i ? n : n[0].toUpperCase() + n.slice(1)).join(', ')} potted` : '';
        // Lesson mode keeps only a stroke that scores; any other it rewinds,
        // the break and the ball on with it (LessonMode.restoreState), so
        // the break is not over and nothing goes back on its spot.
        if (this.lesson.practiceVerdict(legal)){
            if (potLine) this.ui.log(`${potLine}, but ${this.noScoreWhy(shot, first)}: no score`);
            return;
        }
        const res = rules.practiceShot({ potted: pots, table: tableView(game.balls), positions: game.positions() });
        this.respotAt(res.respotAt);
        if (legal){
            this.practiceBreak += pots.reduce((sum, id) => sum + valueOf(id), 0);
            if (this.practiceBreak > this.practiceHigh) this.practiceHigh = this.practiceBreak;
            this.ui.log(`${potLine}: your break ${this.practiceBreak}`);
        } else {
            if (potLine) this.ui.log(`${potLine}, but ${this.noScoreWhy(shot, first)}: no score`);
            if (this.practiceBreak) this.ui.log(`Break over: ${this.practiceBreak}`);
            this.practiceBreak = 0;
            rules.practiceReset();
        }
        for (const q of res.respotAt) this.ui.log(`The ${ballName(q.id)} goes back on ${rules.spotWord(q)}`);

        const table = tableView(game.balls);
        const on = rules.practiceTargets(table);
        if (!on.length){
            this.state = 'cleared';
            this.ui.showMessage('Table cleared!', `Your break: ${this.practiceBreak}. Best: ${this.practiceHigh}.`,
                                ['playAgainBtn', 'msgMenuBtn']);
            return;
        }
        this.ui.log(`Now on ${this.practiceOnWords()}`);
    }

    /** Why a practice stroke that potted something scored nothing. */
    noScoreWhy(shot, first){
        return shot.scratch ? 'the cue ball went in'
            : !shot.on.includes(first) ? 'it was not the ball on that you hit first'
            : 'a ball that was not on went in';
    }

    /** What snooker practice is on now, in words: "a red", "any colour",
        "the pink". */
    practiceOnWords(){
        const table = tableView(this.game.balls);
        const phase = this.rules.practicePhase(table);
        const on = this.rules.practiceTargets(table);
        return phase === 'red' ? 'a red' : phase === 'colour' ? 'any colour'
            : on.length ? `the ${ballName(on[0])}` : 'nothing';
    }
}

export { GameState };
