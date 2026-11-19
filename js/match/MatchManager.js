import { AIPlayer } from './AIPlayer.js';
import { Lag } from './Lag.js';
import { Ball } from '../physics/Ball.js';
import { Table } from '../physics/Table.js';
import { tableView } from './Rules.js';
import { SnookerMatch } from './SnookerMatch.js';
import { BAULK_X, D_RADIUS } from './SnookerSpec.js';
import { renderGroupPanel } from '../ui/MatchHud.js';

/**
 * A match against the AI, 8-ball, 9-ball or snooker: turns, ball in hand
 * and settle timing, with the lag for the break (Lag.js) first. The game's
 * own rules come from the rules object passed to start() (Rules.js,
 * SnookerRules.js); a snooker match's frames, strokes and verdicts are
 * SnookerMatch's (`this.snooker`, null in pool).
 */
class MatchManager {
    constructor(game, gameState){
        this.game = game;
        this.gameState = gameState;
        this.ui = gameState.ui;
        this.active = false;
        this.difficulty = 'medium';

        this.ai = new AIPlayer(game);
        this.ai.onShot = () => this.onShotFired('ai');

        this.ballInHand = null;   // 'player' | 'ai' | null
        this.phase = 'play';      // 'lag' | 'play'
        this.rules = null;        // set by start()
        this.snooker = null;      // a snooker match (SnookerMatch)
        this.lag = new Lag(this);

        document.getElementById('aiDifficulty').onchange =
            evt => this.setDifficulty(evt.target.value);
    }

    /** The player may move the cue ball now: ball in hand, or placing their
        break. */
    get playerPlacing(){
        return this.active && this.turn === 'player'
            && (this.ballInHand === 'player' || this.isBreak)
            && this.gameState.state === 'playing' && this.game.cueball.isSleeping
            && !this.gameState.charging;
    }

    setDifficulty(level){
        this.difficulty = level;
        this.ai.setDifficulty(level);
        const sel = document.getElementById('aiDifficulty');
        if (sel.value !== level) sel.value = level;
        if (this.active) this.ui.log(`AI difficulty: ${level}`);
    }

    /** `opts.bestOf`: frames in a snooker match (1, 3 or 5). */
    start(difficulty, lag = true, rules, opts = {}){
        this.active = true;
        this.rules = rules;
        this.rules.reset();
        this.snooker = rules.id === 'snooker' ? new SnookerMatch(this, opts.bestOf || 1) : null;
        this.setDifficulty(difficulty);
        this.isBreak = true;
        this.shotActive = false;
        this.shotEvents = null;
        this.ballInHand = null;
        this.aiDelay = 0;
        document.body.classList.add('match');
        this.updateHud();
        const frames = this.snooker && this.snooker.bestOf > 1 ? `, best of ${this.snooker.bestOf} frames` : '';
        this.ui.log(`${rules.name} match vs AI (${difficulty})${frames}`);
        if (lag) this.lag.start();
        else this.startBreak('player');
    }

    /** The plain { id, onTable } list the rules read. */
    tableView(){
        return tableView(this.game.balls);
    }

    /** Ball objects for a list of ids, potted ones left out. */
    ballsFor(ids){
        return this.game.balls.filter(b => ids.includes(b.id) && !b.fallen);
    }

    /** Placement limits: a 9-ball break goes behind the head string, the
        snooker cue ball in hand in the D; pool ball in hand goes anywhere. */
    placementBounds(){
        if (this.active && this.snooker) return { d: { x: BAULK_X, z: 0, r: D_RADIUS } };
        if (this.active && this.isBreak && this.rules.breakInKitchen && this.turn === 'player'){
            return { xMax: -Table.LENGTH / 4 };
        }
        return null;
    }

    abort(){
        this.active = false;
        this.shotActive = false;
        this.ballInHand = null;
        this.phase = 'play';
        this.ai.cancel();
        this.game.lagBall.removeFromTable();
        if (this.snooker){
            this.snooker.abort();
            this.snooker = null;
        }
        document.body.classList.remove('match');
    }

    /** Cushion contacts from Game.onBallCollide. The lag needs the foot
        cushion exactly once and no side rail; in play the rail rule needs a
        cushion after the first contact, and the break counts object balls. */
    onRailContact(ball, rail){
        if (this.phase === 'lag'){
            this.lag.onRail(ball, rail);
            return;
        }
        if (!this.shotActive) return;
        const ev = this.shotEvents;
        if (this.game.cueball.firstContactId !== null) ev.railAfter = true;
        if (ball.id > 0) ev.railBalls.add(ball.id);
    }

    /** Lag settled (`lagged`) or skipped: rack the game and hand `who` the
        break. In snooker the lag's winner chooses who breaks off. */
    startBreak(who, lagged = false){
        if (this.snooker){
            this.snooker.afterLag(who, lagged);
            return;
        }
        this.phase = 'play';
        this.isBreak = true;
        this.shotActive = false;
        this.game.rack(this.rules.layout(Ball.RADIUS, Table.LENGTH / 4, this.game.mode === 'snooker'));
        this.setTurn(who, true);
        if (who === 'player'){
            this.ui.log(this.gameState.timedBreak
                ? 'Your break — time the needle, up to 200% if you find the red'
                : 'Your break — the power bar opens up to 150% for it');
            this.ui.show('placeBallBtn');
            this.ui.log(this.rules.breakInKitchen
                ? 'Place your break anywhere behind the head string with Place Ball (P), or just shoot from here'
                : 'Place your break with Place Ball (P), or just shoot from here');
            if (this.rules.id === '9ball'){
                this.ui.log('Hit the 1 first — a pot or four balls to a cushion makes the break legal');
            }
        } else {
            this.ui.log('The AI breaks');
        }
    }

    other(who){
        return who === 'player' ? 'ai' : 'player';
    }

    setTurn(who, keepTurn = false){
        this.turn = who;
        this.gameState.coachPanel.hide();
        // 'watching' locks out player shot input while the AI is at the table.
        this.gameState.state = who === 'player' ? 'playing' : 'watching';
        document.getElementById('p1Panel').classList.toggle('active', who === 'player');
        document.getElementById('aiPanel').classList.toggle('active', who === 'ai');
        if (who === 'ai'){
            this.gameState.shotLines.clear();
            this.gameState.spinControl.setSpin(0, 0);
            this.aiDelay = 0.9; // a beat before the AI steps up to the table
        } else {
            this.gameState.spinControl.setSpin(0, 0);
            if (!keepTurn) this.ui.log('Your turn');
            if (this.gameState.freeCam.enabled && !this.gameState.placeMode){
                this.ui.log('Free cam is still on — F or Esc to come back and shoot');
            }
        }
        this.updateHud();
    }

    /** Legal target balls for `who` (none during the lag). */
    targetsFor(who){
        if (this.phase === 'lag') return [];
        return this.ballsFor(this.rules.targets(who, this.tableView()));
    }

    /** What `who` would be on after potting `ball`. */
    nextFor(who, ball){
        return this.ballsFor(this.rules.nextTargets(who, this.tableView(), ball.id));
    }

    /** Everything the AI needs to plan a turn. */
    aiContext(){
        if (this.snooker) return this.snooker.aiContext();
        return {
            targets: this.targetsFor('ai'),
            opponents: this.targetsFor('player'),
            tableOpen: this.rules.tableOpen('ai', this.isBreak),
            nextFor: ball => this.nextFor('ai', ball),
            rules: this.rules,
        };
    }

    onShotFired(by){
        if (this.phase === 'lag'){
            this.lag.onShotFired();
            return;
        }
        if (this.snooker){
            this.snooker.onShotFired(by);
            return;
        }
        // Call out the AI's timed break, as for the player's.
        const zone = by === 'ai' && this.ai.plan && this.ai.plan.breakZone;
        if (zone){
            const pct = Math.round(zone.power * 100);
            this.ui.log(zone.label ? `The AI times the break ${zone.label} — ${pct}%`
                                   : `The AI mistimes the break — ${pct}%`);
        }
        this.shotEvents = {
            potted: [],
            scratch: false,
            railAfter: false,       // a cushion after the first contact (rail rule)
            railBalls: new Set(),   // object balls that reached a cushion (break)
            // How things stood when the shot began, for the verdict.
            snapshot: this.rules.beforeShot(by, this.tableView()),
        };
        // Taking the shot spends any placement.
        if (by === 'player') this.ui.hide('placeBallBtn');
        this.ballInHand = null;
        this.shotActive = true;
        this.settleDelay = 0.6; // let the struck balls wake before settle checks
    }

    onBallPotted(id){
        if (this.phase === 'lag'){
            this.lag.onPotted(id);
            return;
        }
        if (this.shotActive) this.shotEvents.potted.push(id);
        this.updateHud();
    }

    onScratch(){
        if (this.phase === 'lag'){ this.lag.onScratch(); return; }
        if (this.shotActive) this.shotEvents.scratch = true;
    }

    update(dt){
        if (!this.active) return;

        this.ai.update(dt);

        if (this.phase === 'lag'){
            this.lag.update(dt);
            return;
        }
        if (this.snooker) this.snooker.update();

        if (this.aiDelay > 0 && !this.shotActive && this.turn === 'ai'
            && this.gameState.state === 'watching'){
            this.aiDelay -= dt;
            // While it steps up the AI works a little each frame: the bank
            // lines its plan reads, with ball in hand where to put the cue
            // ball, and for some levels the pick of pot (AIPlayer.stepUp), so
            // the frame it steps up only places the ball and plans the
            // stroke. That frame itself adds no more of it.
            if (this.aiDelay > 0) this.ai.stepUp(() => this.aiContext(), this.ballInHand === 'ai', this.isBreak);
            if (this.aiDelay <= 0){
                // In snooker the AI may claim or concede the frame instead.
                if (this.snooker && !this.snooker.aiTurnStart()) return;
                if (this.ballInHand === 'ai'){
                    this.ballInHand = null;
                    this.ai.chooseBallInHand(this.aiContext());
                    this.ui.log(this.snooker ? 'The AI places the cue ball in the D' : 'The AI places the cue ball');
                } else if (this.isBreak){
                    this.ai.placeForBreak(this.rules);
                }
                this.ai.beginTurn(this.aiContext());
                if (this.snooker) this.snooker.onAiPlanned();
            }
        }

        if (this.shotActive){
            this.settleDelay -= dt;
            if (this.settleDelay <= 0 &&
                this.game.balls.every(b => b.fallen || b.isSleeping)){
                this.resolveShot();
            }
        }
    }

    resolveShot(){
        if (this.snooker){
            this.snooker.resolve();
            return;
        }
        this.shotActive = false;
        const shooter = this.turn;
        const ev = this.shotEvents;
        const wasBreak = this.isBreak;
        this.isBreak = false;

        // A scratched cue ball has waited in its pocket for every ball to
        // stop (WhiteBall.onEnterHole). It comes back on the head spot, or
        // the nearest free spot to it, before the verdict and any ball in
        // hand.
        const cue = this.game.cueball;
        if (!cue.onTable || cue.fallen) this.game.cueOnHeadSpot();

        const v = this.rules.judge({
            shooter,
            potted: ev.potted,
            scratch: ev.scratch,
            firstContact: this.game.cueball.firstContactId,
            railAfter: ev.railAfter,
            breakRailBalls: ev.railBalls,
            wasBreak,
            snapshot: ev.snapshot,
            table: this.tableView(),
        });

        for (const id of v.respot) this.gameState.respot(id);
        for (const line of v.log) this.ui.log(line);
        this.updateHud();

        if (v.end){
            const winner = v.end.winner === 'shooter' ? shooter : this.other(shooter);
            this.endMatch(winner, v.end.detail);
            return;
        }

        if (v.foul){
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${v.foul}`);
            this.setTurn(opp, true);
            if (opp === 'player'){
                this.ui.show('placeBallBtn');
                this.ui.log('Ball in hand — press Place Ball (P) to move the cue ball, exit to confirm');
            } else {
                this.ui.log('The AI has ball in hand');
            }
            return;
        }

        if (v.keepTurn) this.setTurn(shooter, true);
        else this.setTurn(this.other(shooter));
    }

    endMatch(winner, detail){
        this.ai.cancel();
        this.shotActive = false;
        this.gameState.state = 'matchover';
        this.updateHud();
        const title = winner === 'player' ? 'You win!' : 'AI wins';
        const body = winner === 'player'
            ? `${detail} Nice shooting.`
            : detail;
        this.ui.showMessage(title, body, ['rematchBtn', 'msgMenuBtn']);
    }

    updateHud(){
        if (!this.rules) return;
        if (this.snooker){
            // The snooker scoreboard replaces the group panels.
            this.ui.hide('matchHud');
            this.snooker.renderHud();
            return;
        }
        const table = this.tableView();
        if (this.rules.id === '9ball'){
            // One shared rack: the strip's name tabs show the turn.
            const lag = this.phase === 'lag';
            const active = lag ? null : this.turn;
            const status = lag ? '' : (this.ballInHand === active ? 'ball in hand' : 'shooting');
            this.ui.hide('matchHud');
            this.gameState.renderNineHud({ active, status, lag });
            return;
        }
        this.ui.show('matchHud');
        renderGroupPanel('p1Panel', this.rules.hud('player', table), this.rules);
        renderGroupPanel('aiPanel', this.rules.hud('ai', table), this.rules);
    }
}

export { MatchManager };
