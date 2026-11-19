import { templatesFor, templateSVG } from '../ui/PracticeTemplates.js';
import { ballName } from '../match/SnookerSpec.js';

/**
 * Free-practice shot setup: the ball drawer (add or remove balls and drag
 * them into place) and the practice templates.
 */
class BallSetup {
    constructor(gameState){
        this.gs = gameState;
        this.placeMode = false;     // catalogue drawer + drag-any-ball camera
        this.templatesOpen = false;
        this.grid = document.getElementById('catalogGrid');
        this.templateList = document.getElementById('templateList');
    }

    /* ---------- The catalogue ---------- */

    toggleCatalog(){
        if (this.placeMode) this.exitPlaceMode();
        else this.enterPlaceMode();
    }

    enterPlaceMode(){
        const gs = this.gs;
        if (gs.state !== 'playing' || gs.charging || gs.matchManager.active) return;
        this.closeTemplates();
        gs.coachPanel.hide();
        this.placeMode = true;
        // enterCam keeps the current view if already flying.
        gs.cameras.enterCam('setup');
        gs.cameras.refreshButtons();
        this.buildCatalog();
        gs.ui.show('ballCatalog');
        gs.ui.hide('helpBtn'); // the drawer covers its corner
        document.getElementById('catalogBtn').classList.add('active');
        gs.ui.log(gs.overhead.placing === 'setup'
            ? 'Ball setup: tap a ball to add it, drag any ball on the table to place it'
            : 'Ball setup — tap a ball to add it, drag any ball to place it, fly with the pad.');
    }

    /** `quiet`: no log line (the table is being switched). */
    exitPlaceMode(quiet = false){
        if (!this.placeMode) return;
        const gs = this.gs;
        this.placeMode = false;
        gs.cameras.exitCam();
        gs.ui.hide('ballCatalog');
        gs.ui.show('helpBtn');
        // Manual cue keeps the free camera; hand it straight back.
        if (gs.cueStick.manualActive) gs.cameras.enterCam('manual');
        gs.cameras.refreshButtons();
        document.getElementById('catalogBtn').classList.remove('active');
        gs.lesson.recapture(); // new lesson checkpoint
        if (!quiet) gs.ui.log('Ball setup done');
    }

    /** The thumbnails for the ball set in play, built once per set: the cue
        ball and 1-15 as their pictures, or the cue ball, the reds and the
        colours as plain colour circles. */
    buildCatalog(){
        const snooker = this.gs.game.onSnooker;
        if (this.catalogSnooker !== snooker){
            this.grid.replaceChildren();
            this.catalogSnooker = snooker;
        }
        if (!this.grid.childElementCount){
            for (const { id, colour } of this.gs.game.balls){
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'catalogItem';
                btn.dataset.id = id;
                const hex = colour === null ? '' : '#' + colour.toString(16).padStart(6, '0');
                btn.innerHTML = id === 0
                    ? '<span class="cueThumb"></span><span class="catLabel">Cue</span>'
                    : colour !== null
                    ? `<span class="ballThumb" style="background-color: ${hex}"></span><span class="catLabel">${this.ballLabel(id)}</span>`
                    : `<img src="assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false"><span class="catLabel">${id}</span>`;
                btn.onclick = () => this.toggleBall(id);
                this.grid.appendChild(btn);
            }
        }
        this.refreshCatalog();
    }

    /** A ball's name in the drawer and the log: "3 ball", or "Red",
        "Yellow" ... on the snooker table. */
    ballLabel(id){
        if (id === 0) return 'Cue ball';
        if (!this.gs.game.onSnooker) return `${id} ball`;
        const name = ballName(id);
        return name[0].toUpperCase() + name.slice(1);
    }

    /** Light up the balls that are on the table. */
    refreshCatalog(){
        if (!this.grid.childElementCount) return;
        const balls = this.gs.game.balls;
        for (const btn of this.grid.children){
            const ball = balls.find(b => b.id === +btn.dataset.id);
            btn.classList.toggle('active', !!ball && ball.onTable);
        }
    }

    /** Add the tapped ball at a free spot, or take it back off. */
    toggleBall(id){
        const gs = this.gs, game = gs.game;
        const ball = game.balls.find(b => b.id === id);
        if (!ball) return;
        const name = this.ballLabel(id);
        if (ball.onTable){
            ball.removeFromTable();
            if (id !== 0) gs.ballsOnTable = gs.ballsOnTable.filter(n => n !== id);
            gs.ui.log(`${name} removed`);
        } else {
            const spot = game.freeSpot();
            ball.placeAt(spot.x, spot.z);
            if (id !== 0 && !gs.ballsOnTable.includes(id)) gs.ballsOnTable.push(id);
            gs.ui.log(`${name} added — drag it where you want it`);
        }
        gs.lesson.recapture();
        this.refreshCatalog();
    }

    /* ---------- Templates ---------- */

    toggleTemplates(){
        if (this.templatesOpen) this.closeTemplates();
        else this.openTemplates();
    }

    openTemplates(){
        const gs = this.gs;
        if (gs.state !== 'playing' || gs.matchManager.active) return;
        this.exitPlaceMode();
        gs.coachPanel.hide(); // same slot as the templates
        gs.input.foldCueDrawerOnPhone();

        this.buildTemplates();
        this.templatesOpen = true;
        gs.ui.show('templatesMenu');
        gs.ui.hide('helpBtn');
        document.getElementById('templatesBtn').classList.add('active');
    }

    closeTemplates(){
        if (!this.templatesOpen) return;
        this.templatesOpen = false;
        this.gs.ui.hide('templatesMenu');
        this.gs.ui.show('helpBtn');
        document.getElementById('templatesBtn').classList.remove('active');
    }

    /** The template cards (preview SVG, name, description) for the table
        in play, built once per list: the pool templates, or the snooker
        drills on the snooker table. */
    buildTemplates(){
        const list = templatesFor(this.gs.game.mode);
        if (this.templateSet !== list){
            this.templateList.replaceChildren();
            this.templateSet = list;
        }
        if (this.templateList.childElementCount) return;
        for (const t of list){
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'templateCard';
            card.innerHTML =
                `<span class="tplPreview">${templateSVG(t)}</span>` +
                `<span class="tplText"><span class="tplName">${t.name}</span>` +
                `<span class="tplDesc">${t.goal ? `${t.desc} ${t.goal}` : t.desc}</span></span>`;
            card.onclick = () => this.applyTemplate(t);
            this.templateList.appendChild(card);
        }
    }

    /** Wipe the table and lay out the chosen template, ready to shoot. */
    applyTemplate(t){
        const gs = this.gs, game = gs.game;
        if (gs.state !== 'playing' || gs.matchManager.active) return;
        if (t.table) return this.applySnookerDrill(t);
        gs.cancelCharge();
        game.clearTable();
        game.cueball.placeAt(t.cue.x, t.cue.z);
        gs.ballsOnTable = [];
        for (const b of t.balls){
            const ball = game.balls.find(x => x.id === b.id);
            if (!ball) continue;
            ball.placeAt(b.x, b.z);
            if (!gs.ballsOnTable.includes(b.id)) gs.ballsOnTable.push(b.id);
        }
        gs.practiceMode = 'sandbox';
        gs.rules = null;
        gs.refreshStrip();
        gs.spinControl.setSpin(0, 0);
        gs.shotLines.clear();
        gs.lesson.recapture();
        this.closeTemplates();
        gs.ui.log(`Template: ${t.name}${gs.lesson.active ? ' — lesson mode on' : ''}`);
    }

    /** Lay out a snooker drill on the snooker table: snooker practice
        (GameState.startSnookerPractice) places the balls and plays the
        snooker rules (the ball on, colours back on their spots). Without
        it the balls go down in plain free practice, every ball fair game. */
    applySnookerDrill(t){
        const gs = this.gs, game = gs.game;
        if (!game.onSnooker) return;
        gs.cancelCharge();
        const layout = { cue: t.cue ? { ...t.cue } : null, inHand: !!t.inHand, balls: t.balls.map(b => ({ ...b })) };
        if (gs.startSnookerPractice){
            gs.startSnookerPractice(layout);
        } else {
            game.clearTable();
            if (layout.cue) game.cueball.placeAt(layout.cue.x, layout.cue.z);
            gs.ballsOnTable = [];
            for (const b of layout.balls){
                const ball = game.balls.find(x => x.id === b.id);
                if (!ball) continue;
                ball.placeAt(b.x, b.z);
                if (!gs.ballsOnTable.includes(b.id)) gs.ballsOnTable.push(b.id);
            }
            gs.practiceMode = 'sandbox';
            gs.rules = null;
            gs.refreshStrip();
        }
        gs.spinControl.setSpin(0, 0);
        gs.shotLines.clear();
        gs.lesson.recapture();
        this.closeTemplates();
        gs.ui.log(`Drill: ${t.name}${gs.lesson.active ? '. Lesson mode on' : ''}`);
        gs.ui.log(t.goal);
    }
}

export { BallSetup };
