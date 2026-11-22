import { StrengthBar } from './StrengthBar.js';

// Log lines kept; older ones are dropped.
const LOG_KEEP = 40;
// On the desktop layout, the strip along the bottom the log can fill: its
// 10px margin and at most 104px, then 6px clear (styles.css, --below).
const LOG_BAND = 120;

// touchPlay: the touch layout's practice buttons (touch.css keeps them
// hidden on other screens).
const PRACTICE_ONLY = ['modeBtn', 'placeBallBtn', 'catalogBtn', 'templatesBtn', 'lessonBtn', 'clearBtn',
                       'playBtn', 'play9Btn', 'touchPlay'];
// touchHud and touchPower: the touch layout's buttons and the place of its
// power bar (touch.css keeps them hidden on other screens).
const SHARED_HUD = ['gamelog', 'helpBtn', 'exitBtn', 'cueBtn', 'ghostBtn', 'parallelBtn', 'coachBtn',
                    'overheadBtn', 'freecamBtn', 'timedBtn', 'rackBtn', 'mobileControls', 'spinControl',
                    'touchHud', 'touchPower'];
const ALL_HUD = [...SHARED_HUD, ...PRACTICE_ONLY, 'helpModal', 'coachPanel', 'ballCatalog', 'templatesMenu',
                 'cuePanel', 'freecamControls', 'cancelBtn', 'matchHud', 'nineHud', 'aiDiffWrap',
                 'snookerHud', 'snookerAsk', 'touchMenu'];

/** The DOM side of the game: showing and hiding panels, the log, the
    end-of-game banner, and the power bar. */
class GameUI {
    constructor(){
        this.strengthBar = new StrengthBar();
        this.logList = document.getElementById('gamelog');
        this.sidebar = document.getElementById('sidebar');
        const fit = () => { this.fitSidebar(); this.fitLog(); };
        // The sidebar's height changes as its buttons and the cue settings
        // show and hide (and as the cue settings fold or a label wraps), so
        // each of them is watched. Not the sidebar itself: fitSidebar changes
        // its height, and the browser holds such a change to a watched box
        // over to the next frame (with an error) instead of drawing it now.
        const sizes = new ResizeObserver(fit);
        for (const item of this.sidebar.children) sizes.observe(item);
        // The room the sidebar has follows the window and, on tablets held
        // upright, the banners above it: a match or the snooker table (the
        // body's classes) and the 9-ball strip.
        const classes = new MutationObserver(fit);
        classes.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        classes.observe(document.getElementById('nineHud'), { attributes: true, attributeFilter: ['class'] });
        window.addEventListener('resize', fit);
    }

    /** With the cue settings open, the sidebar's buttons close up (its class
        `tight`, styles.css) only when they don't fit at full size in the room
        the sidebar has. Measured at full size every time, so it never flips
        back and forth. Not in the touch layout, where the buttons are in the
        Menu pop-up. */
    fitSidebar(){
        const bar = this.sidebar;
        bar.classList.toggle('tight', false);
        const tight = !document.body.classList.contains('touch')
            && !document.getElementById('cuePanel').classList.contains('hide')
            && bar.scrollHeight > bar.clientHeight;
        bar.classList.toggle('tight', tight);
    }

    /** On the desktop layout the log moves right of the sidebar (the body's
        class `logBeside`, styles.css) only while the sidebar's buttons reach
        down into the log's strip; otherwise it keeps to the left edge. */
    fitLog(){
        const box = this.sidebar.getBoundingClientRect();
        const reaches = box.height > 0 && box.bottom > window.innerHeight - LOG_BAND;
        document.body.classList.toggle('logBeside', reaches);
    }

    show(id){ document.getElementById(id).classList.remove('hide'); }

    hide(id){ document.getElementById(id).classList.add('hide'); }

    log(text){
        const item = document.createElement('li');
        item.textContent = text;
        this.logList.appendChild(item);
        while (this.logList.childElementCount > LOG_KEEP) this.logList.firstElementChild.remove();
    }

    showPracticeHud(){
        SHARED_HUD.forEach(id => this.show(id));
        PRACTICE_ONLY.forEach(id => this.show(id));
        document.getElementById('playBtn').textContent = 'Play 8-ball';
    }

    showMatchHud(){
        // MatchManager shows Place Ball and the 9-ball strip when they apply.
        SHARED_HUD.forEach(id => this.show(id));
        this.show('matchHud');
        this.show('aiDiffWrap');
        PRACTICE_ONLY.forEach(id => this.hide(id));
        ['nineHud', 'ballCatalog', 'templatesMenu'].forEach(id => this.hide(id));
    }

    /** Full-screen end-of-game banner. `buttons` picks what it offers:
        re-rack for practice, rematch / exit to menu for a match, the next
        frame of a snooker match. */
    showMessage(title, body, buttons){
        const message = document.getElementById('message');
        message.children[0].textContent = title;
        message.children[1].textContent = body;
        this.show('message');
        buttons.forEach(id => this.show(id));
    }

    hideMessage(){
        this.hide('message');
        ['playAgainBtn', 'rematchBtn', 'nextFrameBtn', 'msgMenuBtn'].forEach(id => this.hide(id));
    }

    /** Hide every in-game element. */
    hideAllHud(){
        ALL_HUD.forEach(id => this.hide(id));
        this.hideMessage();
    }

    update(dt){
        if (this.strengthBar.visible) this.strengthBar.update(dt);
    }
}

export { GameUI };
