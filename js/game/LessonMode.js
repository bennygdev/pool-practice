import { tableView } from '../match/Rules.js';

/**
 * Lesson mode: miss a shot in free practice and the table rewinds; pot and
 * you carry on. In 9-ball the lowest ball must be hit first. In snooker
 * practice with the rules a stroke must score (the ball on hit first and
 * potted, the cue ball staying up), and a rewind also takes the practice
 * rules back: the ball on, the break and the cue ball in hand.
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
        // Snooker practice: the stroke waits for the practice rules' verdict
        // (null until it comes, then whether the stroke scored).
        this.waitVerdict = false;
        this.verdict = null;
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

    /** Snooker practice with the rules is on. */
    get snookerPractice(){
        const gs = this.gs;
        return gs.practiceMode === 'snooker' && !!gs.rules && gs.rules.id === 'snooker';
    }

    /** The cue ball and every object ball on the bed, and in snooker
        practice the rules' state (the ball on, the break, in hand). A pool
        cue ball waiting in its pocket after a scratch is taken where it
        comes back (Game.headSpot). */
    captureState(){
        const gs = this.gs, game = gs.game;
        const waiting = !game.onSnooker && gs.cueOff && !game.cueball.onTable;
        const cue = waiting ? game.headSpot() : game.cueball.mesh.position;
        const balls = game.balls
            .filter(b => b.id !== 0 && b.onTable && !b.fallen)
            .map(b => ({ id: b.id, x: b.mesh.position.x, z: b.mesh.position.z }));
        const s = { cue: { x: cue.x, z: cue.z }, balls };
        if (this.snookerPractice){
            s.practice = { phase: gs.rules.practice.phase, break: gs.practiceBreak, inHand: gs.practiceInHand };
        }
        return s;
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
        // A cue ball waiting in its pocket is back with the rest.
        gs.cueOff = false;
        if (s.practice && this.snookerPractice){
            gs.rules.practice.phase = s.practice.phase;
            gs.practiceBreak = s.practice.break;
            gs.practiceInHand = s.practice.inHand;
            gs.practiceShot = null;
        }
        gs.spinControl.setSpin(0, 0);
        gs.shotLines.clear();
        gs.shotCoach.reset();
        // Undo a "cleared" banner if the rewound shot had emptied the rack.
        if (gs.state === 'cleared'){ gs.state = 'playing'; gs.ui.hideMessage(); }
        gs.refreshStrip();
    }

    /** A shot has been struck: watch it for the keep-or-rewind verdict. */
    onShotFired(){
        if (!this.active) return;
        const gs = this.gs, rules = gs.rules;
        this.pending = true;
        this.potted = 0;
        this.scratch = false;
        this.settle = 0.35; // let the cue ball get moving
        // Snooker practice judges the stroke itself (GameState.fireShot has
        // started watching it).
        this.waitVerdict = this.snookerPractice && !!gs.practiceShot;
        this.verdict = null;

        this.lowest = rules && rules.id === '9ball' ? rules.lowest(tableView(this.gs.game.balls)) : null;
    }

    onPot(){ if (this.pending) this.potted++; }

    onScratch(){ if (this.pending) this.scratch = true; }

    /** The snooker practice rules have judged the stroke: `scored` or not.
        True when the lesson will rewind it, so the rules leave the break
        and the ball on alone. */
    practiceVerdict(scored){
        if (!this.pending || !this.waitVerdict) return false;
        this.verdict = scored;
        return !scored;
    }

    /** Once the shot settles: keep the table (a ball dropped) or rewind it. */
    update(dt){
        if (!this.pending) return;
        if (this.settle > 0){ this.settle -= dt; return; }
        const gs = this.gs, game = gs.game;
        // A cue ball waiting in its pocket after a scratch counts as
        // stopped: the rewind puts it back.
        const settled = game.balls.every(b => b.fallen || b.isSleeping);
        if (!settled) return;
        if (this.waitVerdict && this.verdict === null){
            // The practice rules are still to judge it; with their stroke
            // dropped (the table was reset), judge it the plain way.
            if (gs.practiceShot) return;
            this.waitVerdict = false;
        }

        this.pending = false;
        const snooker = this.waitVerdict;
        const wrongBall = this.lowest !== null && game.cueball.firstContactId !== this.lowest;
        const kept = snooker ? this.verdict : this.potted > 0 && !this.scratch && !wrongBall;
        if (kept){
            if (gs.ballsOnTable.length === 0 || gs.state === 'cleared'){
                this.snapshot = null;
                this.active = false;
                gs.ui.log(snooker ? 'Lesson complete: all balls potted!' : 'Lesson complete — all balls potted!');
            } else {
                this.snapshot = this.captureState();
                gs.ui.log(snooker ? 'Potted: keep going.' : 'Potted — keep going.');
            }
            return;
        }
        if (snooker){
            const why = this.scratch ? 'In-off' : this.potted > 0 ? 'No score' : 'Missed';
            this.restoreState(this.snapshot);
            gs.ui.log(`${why}: table rewound, try again. Still on ${gs.practiceOnWords()}, ` +
                      `your break ${gs.practiceBreak}`);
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
