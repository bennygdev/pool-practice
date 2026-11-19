const $ = id => document.getElementById(id);

/** A touch screen (a phone or a tablet, at any size): its main pointer is
    a finger, which can't hover. A screen driven by a mouse keeps the
    desktop layout at every size. styles.css asks the same question to keep
    its size-based layouts to mouse-driven screens. */
const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
// The banners along the top: the drawers, the snooker choice and the
// end-of-game banner keep below the lowest one in view (--banner-bottom).
const BANNERS = ['matchHud', 'nineHud', 'snookerHud'];
// What moves into the menu on a touch screen, and where it goes there: the
// settings above (or beside) the sidebar's buttons.
const IN_MENU = [['aiDiffWrap', 'menuSettings'], ['cuePanel', 'menuSettings'], ['sidebar', 'menuBody']];
// Upright phones (touch.css): the drawers open on the right, over the
// practice buttons.
const UPRIGHT_PHONE = '(orientation: portrait) and (max-width: 600px)';
const DRAWERS = ['coachPanel', 'templatesMenu', 'ballCatalog'];

/**
 * The touch layout (css/touch.css), switched on by the class `touch` on the
 * body. In place of the sidebar:
 * - four square buttons top left: Exit, Coach, Aim assist (the A key's
 *   suggested shot, the star) and Menu;
 * - below them, the way out of whatever mode is running and the buttons
 *   that matter right now: Place Ball (Done Placing while placing) when the
 *   cue ball may be placed, Exit Cam in the free camera, Done in Ball
 *   Setup, 3D View in the overhead view, and Exit Manual Cue;
 * - in free practice, the practice buttons on the right: Play 8-ball (Rack
 *   Snooker on the snooker table), Play 9-ball and Clear table;
 * - the power bar on the left edge, which shoots (TouchShot);
 * - the Menu pop-up holds every other sidebar button, the cue settings,
 *   the AI difficulty and How to play. A tap on a button there runs it and
 *   closes the menu.
 * The log shows its newest line only; a tap on it shows the last twelve,
 * and another tap, or a tap anywhere else, folds it again.
 */
class TouchLayout {
    constructor(gameState){
        this.gs = gameState;
        this.enabled = false;
        this.logOpen = false;
        // Where each piece moved into the menu goes back to.
        this.homes = new Map();
        this.menu = $('touchMenu');
        this.log = $('gamelog');
        // The buttons below the four, with what they show now.
        this.modes = {};
        for (const id of ['tbPlace', 'tbCam', 'tbSetup', 'tbView', 'tbManual']){
            this.modes[id] = { el: $(id), on: false, text: $(id).textContent, lit: false };
        }
        // The practice buttons: put away (`off`) while they don't apply.
        this.play = { el: $('touchPlay'), off: false, snooker: null };
        this.uprightPhone = window.matchMedia(UPRIGHT_PHONE);
        this.observer = new ResizeObserver(() => this.measure());
        this.wire();

        // Set once at load, and again if the main pointer changes (a mouse
        // plugged into a tablet), so the page and the styles always agree.
        const query = window.matchMedia(TOUCH_QUERY);
        this.apply(query.matches);
        query.addEventListener('change', e => this.apply(e.matches));
    }

    wire(){
        const gs = this.gs;
        const on = (id, action) => { $(id).onclick = () => action(); };
        on('tbExit', () => gs.exitToMenu());
        on('tbCoach', () => gs.coachPanel.toggle());
        on('tbAim', () => gs.aimHelp.recommend());
        on('tbMenu', () => this.openMenu());
        on('tbPlace', () => gs.cameras.togglePlaceCam());
        on('tbCam', () => gs.cameras.toggleFreeCam());
        on('tbSetup', () => gs.ballSetup.exitPlaceMode());
        on('tbView', () => gs.overhead.toggle());
        on('tbManual', () => gs.cameras.setManualCue(false));
        // The sidebar's own buttons do the work, so the two always agree.
        on('tpPlay', () => $('playBtn').click());
        on('tpPlay9', () => $('play9Btn').click());
        on('tpClear', () => $('clearBtn').click());
        on('menuClose', () => this.closeMenu());
        on('menuHelpBtn', () => { this.closeMenu(); gs.ui.show('helpModal'); });
        // A tap on the backdrop closes the menu; a tap on one of its buttons
        // runs the button (its own handler goes first) and closes it. The
        // cue settings' title and its boxes and sliders keep it open.
        this.menu.addEventListener('click', e => {
            if (e.target === this.menu){ this.closeMenu(); return; }
            const btn = e.target.closest('button');
            if (btn && $('menuBody').contains(btn) && btn.id !== 'cuePanelToggle') this.closeMenu();
        });
        // The log: a tap opens or folds it, a tap anywhere else folds it.
        this.log.addEventListener('click', () => { if (this.enabled) this.setLogOpen(!this.logOpen); });
        document.addEventListener('pointerdown', e => {
            if (this.logOpen && !this.log.contains(e.target)) this.setLogOpen(false);
        }, true);
    }

    /** Switch the touch layout on or off: the class, the sidebar, the cue
        settings and the AI difficulty into the menu or back, and the power
        bar onto the left edge or back (TouchShot). */
    apply(on){
        if (on === this.enabled) return;
        this.enabled = on;
        document.body.classList.toggle('touch', on);
        if (on){
            for (const [id, into] of IN_MENU){
                const el = $(id);
                this.homes.set(id, { parent: el.parentNode, next: el.nextSibling });
                $(into).appendChild(el);
            }
            for (const id of [...BANNERS, 'snookerAsk']) this.observer.observe($(id));
        } else {
            this.closeMenu();
            this.setLogOpen(false);
            this.observer.disconnect();
            for (const [id] of [...IN_MENU].reverse()){
                const home = this.homes.get(id);
                home.parent.insertBefore($(id), home.next);
            }
            document.body.style.removeProperty('--banner-bottom');
            document.body.style.removeProperty('--ask-top');
        }
        this.gs.touchShot.setEnabled(on);
        this.gs.overhead.needsFit = true;
    }

    get menuOpen(){
        return !this.menu.classList.contains('hide');
    }

    openMenu(){
        this.setLogOpen(false);
        this.gs.ui.show('touchMenu');
        $('menuBody').scrollTop = 0;
    }

    closeMenu(){
        this.gs.ui.hide('touchMenu');
    }

    setLogOpen(open){
        this.logOpen = open && this.enabled;
        this.log.classList.toggle('open', this.logOpen);
        // Newest line at the bottom, in view.
        if (this.logOpen) this.log.scrollTop = this.log.scrollHeight;
    }

    /** Where the banners end and the snooker choice starts, for the
        styles (they move and grow with the game, and wrap with the
        screen). */
    measure(){
        let bottom = 0;
        for (const id of BANNERS){
            const r = $(id).getBoundingClientRect();
            if (r.height) bottom = Math.max(bottom, r.bottom);
        }
        const style = document.body.style;
        style.setProperty('--banner-bottom', `${Math.ceil(bottom)}px`);
        const ask = $('snookerAsk').getBoundingClientRect();
        style.setProperty('--ask-top', `${Math.floor(ask.height ? ask.top : window.innerHeight)}px`);
    }

    /* ---------- Every frame ---------- */

    /** The buttons below the four follow the game: each shows while its
        mode runs, or while it matters. */
    update(){
        if (!this.enabled) return;
        const gs = this.gs, fc = gs.freeCam, overhead = gs.overhead;
        const placing = (fc.enabled && fc.mode === 'place') || overhead.placing === 'place';
        this.show('tbPlace', placing || this.mayPlace(), placing ? 'Done Placing' : 'Place Ball', placing);
        this.show('tbCam', fc.enabled && fc.mode === 'inspect');
        this.show('tbSetup', gs.ballSetup.placeMode);
        this.show('tbView', overhead.enabled);
        this.show('tbManual', gs.cueStick.manualAim);
        this.updatePlay();
    }

    /** The practice buttons show in free practice (the sidebar has them
        then), and are put away while balls are placed, in the free camera
        and Ball Setup, and on an upright phone while a drawer is open over
        them. Put away, they keep their place (the overhead view keeps the
        table clear of it) and the menu has them again. */
    updatePlay(){
        const gs = this.gs, p = this.play;
        const practice = !gs.matchManager.active && (gs.state === 'playing' || gs.state === 'cleared');
        const busy = gs.freeCam.enabled || !!gs.overhead.placing || gs.ballSetup.placeMode;
        const covered = this.uprightPhone.matches && DRAWERS.some(id => !$(id).classList.contains('hide'));
        const off = !practice || busy || covered;
        if (off !== p.off){
            p.off = off;
            p.el.classList.toggle('off', off);
        }
        // Play 8-ball racks the snooker table there (GameState.syncTableButtons).
        const snooker = gs.game.onSnooker;
        if (snooker !== p.snooker){
            p.snooker = snooker;
            const name = snooker ? 'Rack Snooker' : 'Play 8-ball';
            $('tpPlay').setAttribute('aria-label', name);
            $('tpPlay').title = name;
        }
    }

    /** May the player place the cue ball now, so Place Ball shows? Ball in
        hand in a match (and placing a break there, or a snooker cue ball in
        hand in the D: MatchManager shows the sidebar's button for those),
        and in practice a cue ball in hand in the D or a break to place. In
        other practice the cue ball moves at any time, from the menu. */
    mayPlace(){
        const gs = this.gs, mm = gs.matchManager;
        if (gs.ballSetup.placeMode || gs.cueStick.manualActive || !gs.cameras.canPlaceCueBall()) return false;
        if (mm.active) return !$('placeBallBtn').classList.contains('hide');
        return gs.practiceCueInHand() || gs.breakShot;
    }

    /** Show or hide one of them, with `text` on it, lit while `lit`. The
        page changes only when one of those does. */
    show(id, on, text = null, lit = false){
        const m = this.modes[id];
        if (m.on !== on){
            m.on = on;
            m.el.classList.toggle('hide', !on);
        }
        if (text && m.text !== text){
            m.text = text;
            m.el.textContent = text;
        }
        if (m.lit !== lit){
            m.lit = lit;
            m.el.classList.toggle('active', lit);
        }
    }
}

export { TouchLayout, TOUCH_QUERY };
