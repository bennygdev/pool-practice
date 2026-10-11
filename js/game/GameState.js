import { GameUI } from '../ui/GameUI.js';
import { AimAssist } from '../assist/AimAssist.js';
import { GhostBall } from '../assist/GhostBall.js';
import { ParallelAim } from '../assist/ParallelAim.js';
import { ShotAdvisor } from '../assist/ShotAdvisor.js';
import { ShotCoach } from '../assist/ShotCoach.js';
import { PositionSearch } from '../assist/PositionSearch.js';
import { FreeCam } from '../ui/FreeCam.js';
import { SpinControl } from '../ui/SpinControl.js';
import { CueStick } from '../ui/CueStick.js';
import { RackStrip } from '../ui/RackStrip.js';
import { CoachPanel } from '../ui/CoachPanel.js';
import { BREAK_TIMED_SCALE, BREAK_ZONES } from '../ui/StrengthBar.js';
import { MatchManager } from '../match/MatchManager.js';
import { AIBreakMeter } from '../match/AIBreakMeter.js';
import { EightBallRules, NineBallRules, tableView, rackSpacing } from '../match/Rules.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { MAX_IMPULSE, BREAK_SCALE } from '../physics/tuning.js';
import { physics } from '../physics/mode.js';
import { trackAction } from '../tracker.js';
import { AimControl } from './AimControl.js';
import { BallSetup } from './BallSetup.js';
import { CameraModes } from './CameraModes.js';
import { Input } from './Input.js';
import { LessonMode } from './LessonMode.js';

/**
 * The game around the table: menu, practice and match modes, racking, taking
 * the shot, pot handling and the per-frame update. Aim, cameras, ball setup,
 * lesson mode and the coach live in their own modules.
 */
class GameState {
    constructor(game){
        this.game = game;
        this.ui = new GameUI();
        this.aimAssist = new AimAssist(game);
        this.ghostBall = new GhostBall(game);
        this.parallelAim = new ParallelAim(game);
        // Before MatchManager, whose AI uses it.
        this.advisor = new ShotAdvisor(game);
        this.freeCam = new FreeCam(game);
        game.freeCam = this.freeCam;
        this.spinControl = new SpinControl((x, y) => this.game.cueball.setSpin(x, y));
        this.cueStick = new CueStick(game, this);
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
        this.matchGame = '8ball';     // what the next match plays
        // Practice break still to play (unlocks the 150% bar).
        this.breakPending = false;
        // Timed break: the break's bar becomes a needle over scoring zones.
        this.timedBreak = false;
        // The 9-ball A-key search in progress.
        this.positionSearch = null;

        this.aiBreakMeter = new AIBreakMeter(this.ui.strengthBar);
        this.shotCoach = new ShotCoach(game, this.aimAssist, this.ui);
        this.coachPanel = new CoachPanel(this);
        this.lesson = new LessonMode(this);
        this.ballSetup = new BallSetup(this);
        this.cameras = new CameraModes(this);
        this.aim = new AimControl(this);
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
               this.cueStick.state !== 'striking' &&
               !(this.matchManager.active && this.matchManager.shotActive);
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

    /** Is `who` about to break on the timed meter? */
    timedBreakFor(who){
        if (!this.timedBreak) return false;
        const mm = this.matchManager;
        if (mm.active) return mm.phase === 'play' && mm.isBreak && mm.turn === who;
        return who === 'player' && this.practiceMode === 'rack' && this.breakPending;
    }

    get timedBreakArmed(){
        return this.timedBreakFor('player');
    }

    /** Takes effect on the next break; update() re-arms the bar. */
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
    }

    /* ---------- Toggles ---------- */

    /** X or the badge on the spin pad: switch between the classic physics and
        the rework, so the two can be compared on the same shot. Only with
        every ball at rest, so a shot never changes model halfway. */
    togglePhysics(){
        const g = this.game;
        const moving = [...g.balls, g.lagBall].some(b => b.onTable && !b.fallen && !b.isSleeping);
        if (moving || this.charging || this.cueStick.state === 'striking'){
            this.ui.log('Physics switch waits until the balls stop');
            return;
        }
        const before = rackSpacing(Ball.RADIUS);
        g.setPhysicsMode(physics.mode === 'classic' ? 'cloth' : 'classic');
        this.respaceRack(before);
        const cloth = physics.mode === 'cloth';
        const badge = document.getElementById('physicsBtn');
        badge.textContent = cloth ? 'New physics' : 'Classic physics';
        badge.classList.toggle('on', cloth);
        this.ui.log(cloth ? 'New physics (experimental): cloth friction and real cue spin'
                          : 'Classic physics: the model from the last commit');
    }

    /** The two physics rack at different spacings (Rules.rackSpacing): a rack
        still waiting for its break moves to the new one. Left alone if any
        ball is off its rack spot. */
    respaceRack(before){
        const mm = this.matchManager;
        const waiting = mm.active ? mm.phase === 'play' && mm.isBreak && !mm.shotActive
                                  : this.practiceMode === 'rack' && this.breakPending;
        const after = rackSpacing(Ball.RADIUS);
        if (!waiting || after.S === before.S) return;
        const footX = Table.LENGTH / 4;
        const moves = [];
        for (const b of this.game.balls){
            if (b.id <= 0 || !b.onTable || b.fallen) continue;
            const p = b.rigidBody.position;
            const row = Math.round((p.x - footX) / before.ROW);
            const k = Math.round(2 * p.z / before.S);
            if (Math.hypot(p.x - (footX + row * before.ROW), p.z - k * before.S / 2) > 1e-4) return;
            moves.push([b, footX + row * after.ROW, k * after.S / 2]);
        }
        for (const [b, x, z] of moves){
            b.startPosition.set(x, Ball.RADIUS, z);
            b.placeAt(x, z);
        }
        this.lesson.recapture();
    }

    /** Cue-stick mode: drag the stick back and release to shoot. */
    toggleCueMode(){
        const btn = document.getElementById('cueBtn');
        this.cueStick.setEnabled(!this.cueStick.enabled);
        this.syncParallelSettings();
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
        this.aimAssist.setVisible(value);
        const chk = document.getElementById('objLineChk');
        if (chk.checked !== value) chk.checked = value;
        this.ui.log(`Object-ball line ${value ? 'on' : 'off'}`);
    }

    toggleAimLine(){
        this.setTargetLine(!this.game.cueball.showTargetLine);
    }

    toggleMode(){
        const next = this.game.mode === 'snooker' ? 'billiards' : 'snooker';
        this.setTableMode(next);
        this.ui.log(next === 'billiards'
            ? 'Billiards mode — wide pockets, blue cloth'
            : 'Heyball mode — tight pockets');
    }

    /** Switch table type, keeping the practice button and menu picker in sync. */
    setTableMode(mode){
        this.game.setMode(mode);
        this.aimAssist.clear();
        document.getElementById('modeBtn').textContent = mode === 'snooker' ? 'Heyball' : 'Billiards';
        document.getElementById('tableSnookerBtn').classList.toggle('active', mode === 'snooker');
        document.getElementById('tableBilliardsBtn').classList.toggle('active', mode === 'billiards');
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
        by default), 'empty' leaves a bare table. */
    resetTable(setup = 'rack', rules = null){
        this.ballSetup.exitPlaceMode();
        this.ballSetup.closeTemplates();
        this.cameras.leave();
        this.matchManager.abort();
        this.breakPending = false;
        if (setup === 'empty'){
            this.rules = null;
            this.game.clearTable();
            this.ballsOnTable = [];
        } else {
            this.rules = rules || new EightBallRules();
            this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4));
            this.ballsOnTable = this.rules.ids.slice();
        }
        this.refreshStrip();
        this.ui.strengthBar.hint = null;
        this.spinControl.setSpin(0, 0);
        this.aimAssist.clear();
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
    }

    /** Free Practice from the main menu starts on a bare table. */
    startPractice(){
        this.resetTable('empty');
        this.practiceMode = 'sandbox';
        this.state = 'playing';
        this.ui.showPracticeHud();
        this.ui.log('Empty table — tap "Balls" to set up a shot, or "Play 8-ball" / "Play 9-ball" to rack.');
        trackAction('practice');
    }

    /** Rack `rules` in free practice, ready to break. */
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
        this.matchManager.start(difficulty, document.getElementById('lagChk').checked, rules);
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
        this.refreshStrip();
        this.lesson.recapture();
        this.aimAssist.clear();
        if (this.placeMode) this.ballSetup.refreshCatalog();
        this.ui.log('Table cleared');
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
        this.aimAssist.clear();
        this.shotCoach.reset();
        this.rules = null;
        this.strip.hide();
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

    /** Put a potted ball back on the foot spot. */
    respot(id){
        this.game.spotBall(id);
        if (!this.ballsOnTable.includes(id)) this.ballsOnTable.push(id);
        this.refreshStrip();
        if (this.placeMode) this.ballSetup.refreshCatalog();
    }

    /* ---------- Aiming aids ---------- */

    /** Flash the ghost ball for the pot being lined up (pocket read from the
        aim). With no pot, the button flashes red. */
    showGhostBall(){
        const btn = document.getElementById('ghostBtn');
        const deny = () => {
            btn.classList.remove('deny');
            void btn.offsetWidth; // restart the animation
            btn.classList.add('deny');
        };
        if (!this.canShoot) return deny();
        const ball = this.aim.aimedBall();
        if (!ball) return deny();
        const angle = this.game.aimAngle();
        const shot = this.aimAssist.findIntended(ball, { x: -Math.sin(angle), z: -Math.cos(angle) });
        if (!shot) return deny();
        this.ghostBall.show(shot);
    }

    /** Legal balls for the shooter and the opponent, so suggestions respect
        the foul rules. */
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

    /** A key: the best pot on the aimed ball, with the aim snapped onto it.
        In 9-ball it also searches for the tip and pace that leave the next
        ball. */
    recommendShot(){
        if (!this.canShoot) return;
        const ball = this.aim.aimedBall();
        if (!ball) return;

        // 9-ball's search picks its own pace for position from the base pace.
        const rules = this.matchManager.active ? this.matchManager.rules : this.rules;
        const nine = !!rules && rules.id === '9ball';
        const shot = this.aimAssist.recommend(ball, !nine);
        if (!shot){
            this.ui.log(`No pot for the ${ball.id} ball, not even a bank — aim near another ball`);
            return;
        }

        if (nine){
            this.startPositionAssist(shot);
            return;
        }

        this.aim.along(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
        this.ui.strengthBar.hint = shot.power;
        this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%`);
    }

    /** Start the 9-ball search; a repeat press while it runs is ignored. */
    startPositionAssist(shot){
        if (this.positionSearch && !this.positionSearch.done) return;
        const ctx = this.adviceContext();
        this.positionSearch = new PositionSearch(this.game, shot, ctx.nextFor(shot.ball), ctx.rules);
        this.ui.log(`Working out the position on the ${shot.ball.id}…`);
    }

    /** Apply the search's answer: aim, tip and pace. Falls back to the plain
        pot at centre ball. */
    finishPositionAssist(){
        const s = this.positionSearch;
        this.positionSearch = null;
        const best = s.best;
        if (!best){
            const shot = s.shot;
            this.aim.along(Math.atan2(-shot.aimDir.x, -shot.aimDir.z));
            this.spinControl.setSpin(0, 0);
            this.ui.strengthBar.hint = shot.power;
            this.ui.log(`${shot.label} — cut ${shot.cutDeg}°, power ~${Math.round(shot.power * 100)}%, centre ball (no position found)`);
            return;
        }
        this.aim.along(Math.atan2(-best.aimDir.x, -best.aimDir.z));
        this.spinControl.setSpin(best.x, best.y);
        this.ui.strengthBar.hint = best.power;
        // Finalists were re-run a tenth softer and harder; flag a pace that
        // only works on the number.
        const fragile = v => typeof v === 'number' && v <= -0.29;
        const pace = fragile(best.soft) && fragile(best.hard) ? ' — pace-critical, hit the tick'
                   : fragile(best.hard) ? ' — no harder than the tick'
                   : fragile(best.soft) ? ' — no softer than the tick' : '';
        this.ui.log(`${best.label} — cut ${best.cutDeg}°, power ~${Math.round(best.power * 100)}%, ` +
                    this.advisor.tipLabel(best.x, best.y) + pace);
    }

    /* ---------- The shot ---------- */

    startCharge(){
        this.charging = true;
        this.ui.strengthBar.auto = true;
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
        this.aimAssist.clear();
        this.ghostBall.clear();
        this.parallelAim.hide(); // hidden, not switched off
        this.breakPending = false;
        this.ui.strengthBar.hint = null;
        this.game.strikeCueball(strength, elevation);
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
                : 'Scratch!');
            this.matchManager.onScratch();
        } else {
            this.ui.log('Scratch! Cue ball respotted.');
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

        if (this.placeMode) this.ballSetup.refreshCatalog();
        this.refreshStrip();

        // Only a racked game has a "cleared" banner.
        if (this.practiceMode !== 'rack'){
            this.ui.log(`${id} ball pocketed`);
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
        // 9-ball A key: one shadow run per frame. A shot cancels it.
        if (this.positionSearch){
            if (!this.canShoot) this.positionSearch = null;
            else if (!this.positionSearch.done) this.positionSearch.step();
            else this.finishPositionAssist();
        }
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
        this.ghostBall.update(dt);
        this.parallelAim.update();
        this.lesson.update(dt);
    }
}

export { GameState };
