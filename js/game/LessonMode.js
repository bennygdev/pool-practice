import { tableView } from '../match/Rules.js';

/**
 * Lesson mode: miss a shot in free practice and the table rewinds; pot and
 * you carry on. In 9-ball the lowest ball must be hit first.
 */
class LessonMode {
    constructor(gameState){
        this.gs = gameState;
        this.enabled = false;    // the player's toggle
        this.active = false;     // actually enforcing right now
        this.snapshot = null;    // the table to rewind to
        this.pending = false;    // a shot is in flight, awaiting the verdict
        this.potted = 0;
        this.scratch = false;
        this.settle = 0;         // grace time before judging the shot settled
        this.lowest = null;      // 9-ball: the ball that had to be hit first
    }

    toggle(){
        this.enabled = !this.enabled;
        document.getElementById('lessonBtn').classList.toggle('active', this.enabled);
        this.recapture();
        const ui = this.gs.ui;
        if (this.enabled && !this.active){
            ui.log('Lesson mode on — it kicks in once there are balls to pot');
        } else {
            ui.log(this.enabled ? 'Lesson mode on — pot, or the table rewinds' : 'Lesson mode off');
        }
    }

    /** Enforced whenever there are balls to pot in free practice. */
    updateActive(){
        const gs = this.gs;
        const active = this.enabled && !gs.matchManager.active &&
                       gs.state === 'playing' && gs.ballsOnTable.length > 0;
        if (active && !this.snapshot) this.snapshot = this.captureState();
        if (!active){ this.snapshot = null; this.pending = false; }
        this.active = active;
    }

    /** New checkpoint after any deliberate change (rack, template, ball
        added or moved, the toggle). */
    recapture(){
        this.snapshot = null;
        this.updateActive();
    }

    /** The cue ball and every object ball on the bed. */
    captureState(){
        const game = this.gs.game;
        const cue = game.cueball.mesh.position;
        const balls = game.balls
            .filter(b => b.id !== 0 && b.onTable && !b.fallen)
            .map(b => ({ id: b.id, x: b.mesh.position.x, z: b.mesh.position.z }));
        return { cue: { x: cue.x, z: cue.z }, balls };
    }

    restoreState(s){
        const gs = this.gs, game = gs.game;
        game.clearTable();
        game.cueball.placeAt(s.cue.x, s.cue.z);
        gs.ballsOnTable = [];
        for (const b of s.balls){
            const ball = game.balls.find(x => x.id === b.id);
            if (!ball) continue;
            ball.placeAt(b.x, b.z);
            gs.ballsOnTable.push(b.id);
        }
        gs.spinControl.setSpin(0, 0);
        gs.aimAssist.clear();
        gs.shotCoach.reset();
        // Undo a "cleared" banner if the rewound shot had emptied the rack.
        if (gs.state === 'cleared'){ gs.state = 'playing'; gs.ui.hideMessage(); }
        gs.refreshStrip();
    }

    /** A shot has been struck: watch it for the keep-or-rewind verdict. */
    onShotFired(){
        if (!this.active) return;
        const rules = this.gs.rules;
        this.pending = true;
        this.potted = 0;
        this.scratch = false;
        this.settle = 0.35; // let the cue ball get moving

        this.lowest = rules && rules.id === '9ball' ? rules.lowest(tableView(this.gs.game.balls)) : null;
    }

    onPot(){ if (this.pending) this.potted++; }

    onScratch(){ if (this.pending) this.scratch = true; }

    /** Once the shot settles: keep the table (a ball dropped) or rewind it. */
    update(dt){
        if (!this.pending) return;
        if (this.settle > 0){ this.settle -= dt; return; }
        const gs = this.gs, game = gs.game;
        const settled = game.cueball.isSleeping && game.balls.every(b => b.fallen || b.isSleeping);
        if (!settled) return;

        this.pending = false;
        const wrongBall = this.lowest !== null && game.cueball.firstContactId !== this.lowest;
        if (this.potted > 0 && !this.scratch && !wrongBall){
            if (gs.ballsOnTable.length === 0 || gs.state === 'cleared'){
                this.snapshot = null;
                this.active = false;
                gs.ui.log('Lesson complete — all balls potted!');
            } else {
                this.snapshot = this.captureState();
                gs.ui.log('Potted — keep going.');
            }
            return;
        }
        const why = this.scratch ? 'Scratch — back to the start.'
                  : wrongBall ? `Wrong ball first — the ${this.lowest} was on. Table rewound.`
                  : 'Missed — table rewound, try again.';
        this.restoreState(this.snapshot);
        gs.ui.log(why);
    }
}

export { LessonMode };
