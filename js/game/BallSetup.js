import { TEMPLATES, templateSVG } from '../ui/PracticeTemplates.js';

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
        gs.ui.log('Ball setup — tap a ball to add it, drag any ball to place it, fly with the pad.');
    }

    exitPlaceMode(){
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
        gs.ui.log('Ball setup done');
    }

    /** The thumbnails (cue ball + 1–15), built once. */
    buildCatalog(){
        if (!this.grid.childElementCount){
            for (let id = 0; id <= 15; id++){
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'catalogItem';
                btn.dataset.id = id;
                btn.innerHTML = id === 0
                    ? '<span class="cueThumb"></span><span class="catLabel">Cue</span>'
                    : `<img src="assets/pool-table/${id}ball.png" alt="${id} ball" draggable="false"><span class="catLabel">${id}</span>`;
                btn.onclick = () => this.toggleBall(id);
                this.grid.appendChild(btn);
            }
        }
        this.refreshCatalog();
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
        const name = id === 0 ? 'Cue ball' : `${id} ball`;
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

    /** The template cards (preview SVG, name, description), built once. */
    buildTemplates(){
        if (this.templateList.childElementCount) return;
        for (const t of TEMPLATES){
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'templateCard';
            card.innerHTML =
                `<span class="tplPreview">${templateSVG(t)}</span>` +
                `<span class="tplText"><span class="tplName">${t.name}</span>` +
                `<span class="tplDesc">${t.desc}</span></span>`;
            card.onclick = () => this.applyTemplate(t);
            this.templateList.appendChild(card);
        }
    }

    /** Wipe the table and lay out the chosen template, ready to shoot. */
    applyTemplate(t){
        const gs = this.gs, game = gs.game;
        if (gs.state !== 'playing' || gs.matchManager.active) return;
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
        gs.aimAssist.clear();
        gs.lesson.recapture();
        this.closeTemplates();
        gs.ui.log(`Template: ${t.name}${gs.lesson.active ? ' — lesson mode on' : ''}`);
    }
}

export { BallSetup };
