import { AIPlayer } from './AIPlayer.js';
import { Ball } from './Ball.js';
import { RAIL_X, RAIL_Z } from './AimAssist.js';
import { Raycaster, Plane, Vector2, Vector3 } from '../../libs/three137/three.module.js';

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

// WPA ball colours, shared by a solid and the stripe seven above it.
const BALL_COLORS = {
    1: '#f5c61f', 2: '#123ecd', 3: '#cd1b12', 4: '#8412cd',
    5: '#ff7f00', 6: '#269c0f', 7: '#a20000', 8: '#111111',
};

const groupOf = id => id === 8 ? 'eight' : (id < 8 ? 'solid' : 'stripe');
const colorOf = id => BALL_COLORS[id <= 8 ? id : id - 8];

/**
 * A match of 8-ball against the AI. Owns the turn state machine and rules:
 * the player breaks; pots off the break keep the turn but leave the table
 * open; the first ball potted after that assigns solids/stripes; potting one
 * of your own keeps your turn; a dry shot or a scratch passes it (the cue
 * ball respots behind the headstring, as in practice). The 8 ball ends the
 * game — early it's a loss, after clearing your group it's the win, unless
 * the cue ball follows it down on the same shot, which loses instead.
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

        // Ball-in-hand drag (after an AI foul): project the pointer onto the
        // table plane through the ball centre, FreeCam-style.
        this.ballInHand = null;   // 'player' | 'ai' | null
        this.dragPointer = null;
        this.dragMoved = false;
        this.raycaster = new Raycaster();
        this.plane = new Plane(new Vector3(0, 1, 0), -Ball.RADIUS);
        this.ndc = new Vector2();
        this.hit = new Vector3();
        // Measured ball-centre hug lines — placement right up to the cushions.
        this.xLimit = RAIL_X;
        this.zLimit = RAIL_Z;

        // Capture phase so a grab of the cue ball wins over OrbitControls.
        window.addEventListener('pointerdown', this.onPointerDown.bind(this), true);
        window.addEventListener('pointermove', this.onPointerMove.bind(this));
        window.addEventListener('pointerup', this.onPointerUp.bind(this));

        document.getElementById('aiDifficulty').onchange =
            evt => this.setDifficulty(evt.target.value);
    }

    /** The player may pick the cue ball up right now. */
    get playerPlacing(){
        return this.active && this.ballInHand === 'player' && this.turn === 'player'
            && this.gameState.state === 'playing' && this.game.cueball.isSleeping
            && !this.gameState.charging;
    }

    onPointerDown(e){
        if (!this.playerPlacing || this.dragPointer !== null) return;
        if (e.target !== this.game.renderer.domElement) return;

        this.ndc.set(
            (e.clientX / window.innerWidth) * 2 - 1,
            -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(this.ndc, this.game.camera);
        if (this.raycaster.intersectObject(this.game.cueball.mesh).length === 0) return;

        e.stopPropagation(); // keep OrbitControls from orbiting during the drag
        this.dragPointer = e.pointerId;
        this.dragMoved = false;
    }

    onPointerMove(e){
        if (e.pointerId !== this.dragPointer) return;
        this.dragMoved = true;
        this.moveBallTo(e);
    }

    onPointerUp(e){
        if (e.pointerId !== this.dragPointer) return;
        this.dragPointer = null;
        // A placement drag, not a tap — don't let the click charge a shot.
        // (A clean tap on the ball still starts the charge as usual.)
        if (this.dragMoved) this.gameState.suppressNextClick = true;
    }

    /** Slide the held cue ball under the pointer; positions that would sit
        inside another ball are ignored so it can't be wedged illegally. */
    moveBallTo(e){
        this.ndc.set(
            (e.clientX / window.innerWidth) * 2 - 1,
            -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(this.ndc, this.game.camera);
        if (!this.raycaster.ray.intersectPlane(this.plane, this.hit)) return;

        const x = Math.max(-this.xLimit, Math.min(this.xLimit, this.hit.x));
        const z = Math.max(-this.zLimit, Math.min(this.zLimit, this.hit.z));

        const cue = this.game.cueball;
        for (const b of this.game.balls){
            if (b === cue || b.fallen) continue;
            if (Math.hypot(b.mesh.position.x - x, b.mesh.position.z - z)
                < 2 * Ball.RADIUS + 0.002) return;
        }

        cue.rigidBody.velocity.set(0, 0, 0);
        cue.rigidBody.angularVelocity.set(0, 0, 0);
        cue.rigidBody.position.set(x, Ball.RADIUS, z);
        cue.rigidBody.sleep();
        cue.mesh.position.set(x, Ball.RADIUS, z);
    }

    setDifficulty(level){
        this.difficulty = level;
        this.ai.setDifficulty(level);
        const sel = document.getElementById('aiDifficulty');
        if (sel.value !== level) sel.value = level;
        if (this.active) this.ui.log(`AI difficulty: ${level}`);
    }

    start(difficulty){
        this.active = true;
        this.setDifficulty(difficulty);
        this.groups = { player: null, ai: null };
        this.potted = new Set();
        this.isBreak = true;
        this.shotActive = false;
        this.shotEvents = null;
        this.ballInHand = null;
        this.dragPointer = null;
        this.aiDelay = 0;
        document.body.classList.add('match');
        this.setTurn('player', true);
        this.updateHud();
        this.ui.log(`Match vs AI (${difficulty}) — your break!`);
    }

    abort(){
        this.active = false;
        this.shotActive = false;
        this.ballInHand = null;
        this.dragPointer = null;
        this.ai.cancel();
        document.body.classList.remove('match');
    }

    other(who){
        return who === 'player' ? 'ai' : 'player';
    }

    name(who){
        return who === 'player' ? 'You' : 'The AI';
    }

    setTurn(who, keepTurn = false){
        this.turn = who;
        // 'watching' locks out all player shot input while the AI is at the
        // table (and hides the aiming lines / player stick with it).
        this.gameState.state = who === 'player' ? 'playing' : 'watching';
        document.getElementById('p1Panel').classList.toggle('active', who === 'player');
        document.getElementById('aiPanel').classList.toggle('active', who === 'ai');
        if (who === 'ai'){
            this.gameState.aimAssist.clear();
            // Clean pad until the AI shows its chosen tip contact at address.
            this.gameState.spinControl.setSpin(0, 0);
            this.aiDelay = 0.9; // a beat before the AI steps up to the table
        } else {
            // Fresh stroke: the red dot returns to centre for every player turn.
            this.gameState.spinControl.setSpin(0, 0);
            if (!keepTurn) this.ui.log('Your turn');
        }
    }

    /** Legal target balls for `who` right now: everything but the 8 while the
        table is open, then their own group, then the 8 once it's cleared. */
    targetsFor(who){
        const group = this.groups[who];
        let ids;
        if (!group){
            ids = [...SOLIDS, ...STRIPES];
        } else {
            ids = (group === 'solid' ? SOLIDS : STRIPES)
                .filter(id => !this.potted.has(id));
            if (!ids.length) ids = [8];
        }
        return this.game.balls.filter(b => ids.includes(b.id) && !b.fallen);
    }

    isOnEight(who){
        const group = this.groups[who];
        if (!group) return false;
        return (group === 'solid' ? SOLIDS : STRIPES)
            .every(id => this.potted.has(id));
    }

    /** Was `id` a legal first contact for the shooter? Open table: anything
        but the 8. On the 8: only the 8. Otherwise: their own group.
        `wasOnEight` is the shooter's status when the shot began. */
    legalFirstContact(who, id, wasOnEight){
        const group = this.groups[who];
        if (!group) return id !== 8;
        if (wasOnEight) return id === 8;
        return groupOf(id) === group;
    }

    onShotFired(by){
        this.shotEvents = {
            potted: [],
            scratch: false,
            // Whether the 8 was the shooter's legal ball when the shot began —
            // potting the last group ball and the 8 together still loses.
            onEight: this.isOnEight(by),
        };
        if (this.ballInHand === 'player') this.ui.hide('freecamBtn');
        this.ballInHand = null; // taking the shot spends the free placement
        this.shotActive = true;
        this.settleDelay = 0.6; // let the struck balls wake before settle checks
    }

    onBallPotted(id){
        this.potted.add(id);
        if (this.shotActive) this.shotEvents.potted.push(id);
        this.updateHud();
    }

    onScratch(){
        if (this.shotActive) this.shotEvents.scratch = true;
    }

    update(dt){
        if (!this.active) return;

        this.ai.update(dt);

        if (this.aiDelay > 0 && !this.shotActive && this.turn === 'ai'
            && this.gameState.state === 'watching'){
            this.aiDelay -= dt;
            if (this.aiDelay <= 0){
                if (this.ballInHand === 'ai'){
                    this.ballInHand = null;
                    this.ai.chooseBallInHand(this.targetsFor('ai'));
                    this.ui.log('The AI places the cue ball');
                }
                this.ai.beginTurn(this.targetsFor('ai'), this.targetsFor('player'),
                                  !this.groups.ai);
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
        this.shotActive = false;
        const shooter = this.turn;
        const ev = this.shotEvents;
        const wasBreak = this.isBreak;
        this.isBreak = false;

        // The 8 ball ends the game whichever way it went down.
        if (ev.potted.includes(8)){
            if (!ev.onEight){
                this.endMatch(this.other(shooter),
                    `${this.name(shooter)} potted the 8 ball too early.`);
            } else if (ev.scratch){
                this.endMatch(this.other(shooter),
                    `${this.name(shooter)} sank the 8 ball but scratched with it.`);
            } else {
                this.endMatch(shooter,
                    `${this.name(shooter)} cleared up and sank the 8 ball.`);
            }
            return;
        }

        // Fouls: a scratch, a whiff, or the wrong ball first — the incoming
        // player gets the cue ball in hand, anywhere on the table.
        const first = this.game.cueball.firstContactId;
        let foul = null;
        if (ev.scratch) foul = 'cue ball potted';
        else if (first === null) foul = 'the cue ball hit nothing';
        else if (!this.legalFirstContact(shooter, first, ev.onEight))
            foul = `wrong ball first (the ${first})`;

        if (foul){
            const opp = this.other(shooter);
            this.ballInHand = opp;
            this.ui.log(`Foul by ${shooter === 'player' ? 'you' : 'the AI'} — ${foul}`);
            this.setTurn(opp, true);
            if (opp === 'player'){
                // Free cam is the precise way to place the ball — allowed in a
                // match only while ball in hand is held (exit cam = confirm).
                this.ui.show('freecamBtn');
                this.ui.log('Ball in hand — use Free Cam (F) to place the cue ball, exit to confirm');
            } else {
                this.ui.log('The AI has ball in hand');
            }
            return;
        }

        if (wasBreak){
            // Pots off the break keep the turn but leave the table open.
            if (ev.potted.length){
                this.ui.log(shooter === 'player'
                    ? 'Balls off the break — shoot again, table still open'
                    : 'The AI potted off the break and stays at the table');
                this.setTurn(shooter, true);
            } else {
                this.setTurn(this.other(shooter));
            }
            return;
        }

        if (!this.groups.player){
            // Open table: the first ball potted claims that group.
            const first = ev.potted[0];
            if (first !== undefined){
                const g = groupOf(first);
                this.groups[shooter] = g;
                this.groups[this.other(shooter)] = g === 'solid' ? 'stripe' : 'solid';
                this.ui.log(`${this.name(shooter)} ${shooter === 'player' ? 'are' : 'is'} on ${g}s`);
                this.updateHud();
                this.setTurn(shooter, true);
            } else {
                this.setTurn(this.other(shooter));
            }
            return;
        }

        const own = this.groups[shooter];
        if (ev.potted.some(id => groupOf(id) === own)){
            this.ui.log(shooter === 'player'
                ? 'Nice — shoot again'
                : 'The AI stays at the table');
            this.setTurn(shooter, true);
        } else {
            this.setTurn(this.other(shooter));
        }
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
        this.renderPanel('p1Panel', this.groups.player);
        this.renderPanel('aiPanel', this.groups.ai);
    }

    renderPanel(panelId, group){
        const panel = document.getElementById(panelId);
        const label = panel.querySelector('.groupLabel');
        const row = panel.querySelector('.ballRow');

        if (!group){
            label.textContent = 'Open table';
            row.innerHTML = '';
            return;
        }

        label.textContent = group === 'solid' ? 'Solids' : 'Stripes';
        row.innerHTML = '';
        const ids = [...(group === 'solid' ? SOLIDS : STRIPES), 8];
        for (const id of ids){
            const icon = document.createElement('span');
            icon.className = 'ballIcon'
                + (id > 8 ? ' stripe' : '')
                + (this.potted.has(id) ? ' potted' : '');
            icon.style.setProperty('--ball-color', colorOf(id));
            const num = document.createElement('span');
            num.className = 'ballNum';
            num.textContent = id;
            icon.appendChild(num);
            row.appendChild(icon);
        }
    }
}

export { MatchManager };
