import { Raycaster, Vector2 } from '../../libs/three137/three.module.js';

const $ = id => document.getElementById(id);
// The upright phone layout (styles.css), in a narrow window driven by a
// mouse: a touch screen has the touch layout (TouchLayout), whose cue
// settings are in the menu.
const UPRIGHT_PHONE = '(max-width: 600px)';
const uprightPhone = () => !document.body.classList.contains('touch') && window.matchMedia(UPRIGHT_PHONE).matches;

/**
 * All input: buttons and menus, keyboard, a tap on the cue ball, and the
 * on-screen pads for touch devices.
 */
class Input {
    constructor(gameState){
        this.gs = gameState;
        this.raycaster = new Raycaster();
        this.pointer = new Vector2();
        const gs = gameState, ui = gs.ui;
        const on = (id, action) => { $(id).onclick = () => action(); };

        // Menus.
        on('menuMatchBtn', () => { ui.hide('mainMenu'); ui.show('difficultyMenu'); });
        on('menuPracticeBtn', () => gs.startPractice());
        on('diffBackBtn', () => { ui.hide('difficultyMenu'); ui.show('mainMenu'); });
        on('diffEasyBtn', () => gs.startMatch('easy'));
        on('diffMediumBtn', () => gs.startMatch('medium'));
        on('diffHardBtn', () => gs.startMatch('hard'));
        on('diffProBtn', () => gs.startMatch('pro'));
        on('gameEightBtn', () => gs.setMatchGame('8ball'));
        on('gameNineBtn', () => gs.setMatchGame('9ball'));
        // On the snooker table the game is snooker; the frames choice.
        on('gameSnookerBtn', () => {});
        for (const n of [1, 3, 5]) on(`frames${n}Btn`, () => gs.setSnookerFrames(n));
        on('tableSnookerBtn', () => gs.setTableMode('snooker'));
        on('tableBilliardsBtn', () => gs.setTableMode('billiards'));
        on('tableSnooker12Btn', () => gs.setTableMode('snooker12'));
        // Lag rules tooltip: hover on desktop, tap on touch.
        const lagHelp = $('lagHelp');
        lagHelp.onclick = () => lagHelp.classList.toggle('open');
        lagHelp.onblur = () => lagHelp.classList.remove('open');

        // Leaving, and the end-of-game banner.
        on('exitBtn', () => gs.exitToMenu());
        on('msgMenuBtn', () => gs.exitToMenu());
        on('rematchBtn', () => gs.startMatch(gs.matchManager.difficulty));
        on('playAgainBtn', () => gs.rackAgain());
        // A snooker match: the next frame, and claiming or conceding one.
        const snooker = action => () => { if (gs.matchManager.snooker) action(gs.matchManager.snooker); };
        on('nextFrameBtn', snooker(s => s.nextFrame()));
        on('claimBtn', snooker(s => s.playerClaim()));
        on('concedeBtn', snooker(s => s.playerConcede()));

        // The left-hand column.
        on('coachBtn', () => gs.coachPanel.toggle());
        on('coachClose', () => gs.coachPanel.hide());
        // "Rack Snooker" on the snooker table.
        on('playBtn', () => gs.game.onSnooker ? gs.rackSnooker() : gs.rack8Ball());
        on('play9Btn', () => gs.rack9Ball());
        on('clearBtn', () => gs.emptyTable());
        on('catalogBtn', () => gs.ballSetup.toggleCatalog());
        on('catalogClose', () => gs.ballSetup.exitPlaceMode());
        on('templatesBtn', () => gs.ballSetup.toggleTemplates());
        on('templatesClose', () => gs.ballSetup.closeTemplates());
        on('lessonBtn', () => gs.lesson.toggle());
        on('timedBtn', () => gs.toggleTimedBreak());
        on('rackBtn', () => gs.toggleRandomRack());
        on('modeBtn', () => gs.toggleMode());
        on('cueBtn', () => gs.toggleCueMode());
        on('overheadBtn', () => gs.overhead.toggle());
        on('freecamBtn', () => gs.cameras.toggleFreeCam());
        on('placeBallBtn', () => gs.cameras.togglePlaceCam());
        on('ghostBtn', () => gs.aimHelp.showGhostBall());
        on('parallelBtn', () => gs.toggleParallelAim());

        // Cue settings drawer, collapsed on phones.
        on('cuePanelToggle', () => this.toggleCueDrawer());
        $('cueLineChk').onchange = e => gs.setGuideLine(e.target.checked);
        $('objLineChk').onchange = e => gs.setTargetLine(e.target.checked);
        $('manualAimChk').onchange = e => gs.cameras.setManualCue(e.target.checked);
        // Parallel aim overlay options.
        for (const [id, option] of [['paTraceChk', 'showTrace'], ['paLinkChk', 'showLink']]){
            const chk = $(id);
            chk.addEventListener('change', () => gs.parallelAim.setOption(option, chk.checked));
        }
        // Phone-sized windows upright or on their side: the phone media
        // queries in styles.css (not on a touch screen, where the cue
        // settings are in the menu).
        const phone = '(max-width: 600px), (orientation: landscape) and (max-height: 500px) and (max-width: 1024px)';
        if (!document.body.classList.contains('touch') && window.matchMedia(phone).matches) this.toggleCueDrawer();

        // How to play: closes with ×, a backdrop tap or Esc.
        on('helpBtn', () => ui.show('helpModal'));
        on('helpClose', () => ui.hide('helpModal'));
        $('helpModal').addEventListener('click', e => {
            if (e.target.id === 'helpModal') ui.hide('helpModal');
        });

        // Touch pads: held aim/tilt nudges repeat, plus the free camera's fly pad.
        on('lineBtn', () => gs.toggleAimLine());
        on('recommendBtn', () => gs.aimHelp.recommend());
        on('cancelBtn', () => gs.cancelCharge());
        this.holdRepeat('aimLeftBtn', () => gs.aim.nudge(1, false));
        this.holdRepeat('aimRightBtn', () => gs.aim.nudge(-1, false));
        this.holdRepeat('pitchUpBtn', () => gs.aim.tilt(1, false));
        this.holdRepeat('pitchDownBtn', () => gs.aim.tilt(-1, false));
        for (const [id, key] of [['fcForward', 'f'], ['fcBack', 'b'], ['fcLeft', 'l'],
                                 ['fcRight', 'r'], ['fcUp', 'u'], ['fcDown', 'd']]){
            this.flyButton(id, key);
        }

        document.addEventListener('keydown', e => this.keydown(e));
        document.addEventListener('keyup', e => this.keyup(e));
        document.addEventListener('click', e => this.click(e));
    }

    /** Fold or unfold the cue settings. On an upright phone, unfolded, they
        take the top of the screen the coach and the templates open in
        (styles.css, the phone sidebar), so unfolding them closes those. */
    toggleCueDrawer(){
        const collapsed = $('cuePanel').classList.toggle('collapsed');
        $('cuePanelArrow').innerHTML = collapsed ? '&#9656;' : '&#9662;';
        if (!collapsed && uprightPhone()){
            if (this.gs.coachPanel.open) this.gs.coachPanel.hide();
            this.gs.ballSetup.closeTemplates();
        }
    }

    /** On an upright phone, fold the cue settings for the coach or the
        templates opening in their place. */
    foldCueDrawerOnPhone(){
        if (!$('cuePanel').classList.contains('collapsed') && uprightPhone()){
            this.toggleCueDrawer();
        }
    }

    /** Press and hold to repeat `action`, like a held arrow key. */
    holdRepeat(id, action){
        const btn = $(id);
        let interval = null;
        const start = e => {
            e.preventDefault();
            action();
            interval = setInterval(action, 60);
        };
        const stop = () => {
            clearInterval(interval);
            interval = null;
        };
        btn.addEventListener('pointerdown', start);
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(type, stop);
    }

    /** Hold a fly-pad button to move the free camera. `move` is looked up per
        event because FreeCam replaces it on every exit. */
    flyButton(id, key){
        const btn = $(id);
        const freeCam = this.gs.freeCam;
        btn.addEventListener('pointerdown', e => { e.preventDefault(); freeCam.move[key] = 1; });
        for (const type of ['pointerup', 'pointerleave', 'pointercancel']){
            btn.addEventListener(type, () => { freeCam.move[key] = 0; });
        }
    }

    keydown(e){
        const gs = this.gs;
        // Esc closes the manual first, whatever else is going on.
        if (e.code === 'Escape' && !$('helpModal').classList.contains('hide')){
            gs.ui.hide('helpModal');
            return;
        }
        // Then the touch layout's menu.
        if (e.code === 'Escape' && gs.touch.menuOpen){
            gs.touch.closeMenu();
            return;
        }
        switch (e.code){
            case 'KeyF': e.preventDefault(); gs.cameras.toggleFreeCam(); return;
            case 'KeyP': e.preventDefault(); gs.cameras.togglePlaceCam(); return;
            case 'KeyO':
                e.preventDefault();
                if (gs.state !== 'notstarted') gs.overhead.toggle();
                return;
            case 'KeyM': {
                const muted = !gs.game.sound.muted;
                gs.game.sound.setMuted(muted);
                gs.ui.log(muted ? 'Sound off' : 'Sound on');
                return;
            }
        }
        // Esc puts down the balls being placed from above.
        if (gs.overhead.placing && e.code === 'Escape'){
            gs.cameras.leave();
            return;
        }
        if (gs.freeCam.enabled){
            // leave() ignores Esc in manual-cue mode, which keeps flying.
            if (e.code === 'Escape') gs.cameras.leave();
            else gs.freeCam.onKeyDown(e);
            return;
        }
        if (gs.state !== 'playing'){
            // While a snooker choice is up (after a foul, or who breaks off)
            // the coach still answers, as its button does.
            if (e.code === 'KeyK' && gs.state === 'deciding') gs.coachPanel.toggle();
            return;
        }

        switch (e.code){
            case 'Space':
                e.preventDefault();
                if (!gs.charging && gs.canShoot) gs.startCharge();
                break;
            case 'ArrowLeft':  e.preventDefault(); gs.aim.nudge(1, e.shiftKey); break;
            case 'ArrowRight': e.preventDefault(); gs.aim.nudge(-1, e.shiftKey); break;
            case 'ArrowUp':    e.preventDefault(); gs.aim.tilt(1, e.shiftKey); break;
            case 'ArrowDown':  e.preventDefault(); gs.aim.tilt(-1, e.shiftKey); break;
            case 'KeyT': gs.toggleAimLine(); break;
            case 'KeyC': gs.toggleCueMode(); break;
            case 'KeyA': gs.aimHelp.recommend(); break;
            case 'KeyK': gs.coachPanel.toggle(); break;
            case 'KeyG': gs.aimHelp.showGhostBall(); break;
            case 'KeyV': gs.toggleParallelAim(); break;
            case 'KeyL': gs.lesson.toggle(); break;
            case 'KeyB': gs.toggleTimedBreak(); break;
            case 'Escape': gs.cancelCharge(); break;
        }
    }

    keyup(e){
        const gs = this.gs;
        if (gs.freeCam.enabled){ gs.freeCam.onKeyUp(e); return; }
        if (e.code === 'Space') gs.releaseShot();
    }

    /** A tap on the cue ball starts the charge; a second tap shoots. From
        above a tap within a finger's reach of the cue ball counts, and the
        click that ends a drag (aiming, the stick, a ball) does nothing. On a
        touch screen the power bar shoots (TouchShot): a tap on the cue ball
        points at it instead, and a tap elsewhere while a finger holds the
        bar does nothing. */
    click(e){
        const gs = this.gs, touchBar = gs.touchShot.enabled;
        if (gs.state !== 'playing' || gs.freeCam.enabled) return;
        if (e.target.closest('button, #helpModal, #touchMenu, .gamelog, #spinControl, #snookerHud, #snookerAsk')) return;
        // The touch bar's own presses are its own.
        if (touchBar && e.target.closest('#touchPower')) return;
        if (gs.overhead.consumeClick()) return;

        if (gs.charging){
            if (!gs.touchShot.holding) gs.releaseShot();
            return;
        }
        if (!gs.canShoot) return;

        // With the cue stick, its drag is the trigger, except on a timed break
        // where the power comes from the meter.
        if (!touchBar && gs.cueStick.enabled && !gs.timedBreakArmed) return;

        this.pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
        this.raycaster.setFromCamera(this.pointer, gs.game.viewCamera);
        if (this.raycaster.intersectObject(gs.game.cueball.mesh).length > 0 || gs.overhead.nearCueBall(e)){
            if (touchBar) gs.touchShot.pointAtBar();
            else gs.startCharge();
        }
    }
}

export { Input };
