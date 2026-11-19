/**
 * Camera modes. The orbit camera is the aim; FreeCam takes over for free
 * look, ball in hand, ball setup and manual cue. In the overhead view
 * (Overhead.js) ball in hand and ball setup drag the balls from above
 * instead, with no flying.
 */
class CameraModes {
    constructor(gameState){
        this.gs = gameState;
        this.freeCam = gameState.freeCam;
        this.lookButton = document.getElementById('freecamBtn');
        this.placeButton = document.getElementById('placeBallBtn');
    }

    /** Free look is allowed in any mode and on either turn, except mid-stroke
        (and while a snooker choice waits, to look the table over first). */
    canEnterFreeCam(){
        const gs = this.gs;
        if (!['playing', 'watching', 'cleared', 'deciding'].includes(gs.state)) return false;
        return !gs.charging && !gs.cueStick.pulling;
    }

    /** May the cue ball be picked up? In practice whenever it is at rest; in a
        match only with ball in hand or when placing your break. */
    canPlaceCueBall(){
        const gs = this.gs, cue = gs.game.cueball;
        if (!cue.onTable || !cue.isSleeping || gs.charging) return false;
        if (gs.matchManager.active) return gs.matchManager.playerPlacing;
        return gs.state === 'playing';
    }

    /** Hand the camera to FreeCam in `mode` and swap the aiming HUD for the
        fly pad. In the overhead view, ball in hand and ball setup stay
        overhead and drag the balls from above (unless the free camera is
        already flying), with no fly pad. */
    enterCam(mode){
        const gs = this.gs;
        gs.shotLines.clear();
        const above = gs.overhead.enabled && (mode === 'place' || mode === 'setup') && !this.freeCam.enabled;
        if (above) gs.overhead.startPlacing(mode);
        else this.freeCam.enable(mode);
        // In a match a 9-ball break is placed behind the head string, the
        // snooker cue ball in hand in the D; otherwise anywhere. Ball setup
        // places any ball anywhere.
        this.freeCam.setBounds(mode === 'setup' ? null : gs.placementBounds());
        if (!above) gs.ui.show('freecamControls');
        // The fly pad takes the spin pad's place.
        gs.ui.hide('mobileControls');
        gs.ui.hide('spinControl');
        gs.ui.hide('cuePanel');
    }

    /** Give the camera back (or end the placing from above) and restore
        the aiming HUD. */
    exitCam(){
        const gs = this.gs;
        gs.overhead.stopPlacing();
        this.freeCam.disable();
        this.freeCam.setBounds(null);
        gs.overhead.syncControls();
        gs.ui.hide('freecamControls');
        gs.ui.show('mobileControls');
        gs.ui.show('spinControl');
        if (gs.cueStick.enabled) gs.ui.show('cuePanel');
    }

    /** Land the camera, whichever mode is flying it. */
    leave(){
        const gs = this.gs;
        if (gs.ballSetup.placeMode){ gs.ballSetup.exitPlaceMode(); return; }
        // Manual cue is left via its own checkbox.
        if (gs.cueStick.manualActive) return;
        if (gs.overhead.placing === 'place'){
            this.exitCam();
            this.refreshButtons();
            gs.ui.log(gs.canShoot ? 'Cue ball placed: line up the shot' : 'Cue ball placed');
            return;
        }
        if (!this.freeCam.enabled) return;
        this.exitCam();
        this.refreshButtons();
        gs.ui.log(gs.canShoot ? 'Camera back on the shot — line it up' : 'Camera back on the table');
    }

    /** Keep the camera buttons saying what the camera is doing. */
    refreshButtons(){
        const fc = this.freeCam, overhead = this.gs.overhead;
        const looking = fc.enabled && fc.mode === 'inspect';
        const placing = (fc.enabled && fc.mode === 'place') || overhead.placing === 'place';
        this.lookButton.textContent = looking ? 'Exit Cam' : 'Free Cam';
        this.lookButton.classList.toggle('active', looking);
        this.placeButton.textContent = placing ? 'Done Placing' : 'Place Ball';
        this.placeButton.classList.toggle('active', placing);
        overhead.button.textContent = overhead.enabled ? '3D View' : 'Overhead';
        overhead.button.classList.toggle('active', overhead.enabled);
    }

    /** Free look: fly anywhere and come back to the shot you left. From the
        overhead view it flies off from the 3D view of the shot lined up,
        and lands back overhead. */
    toggleFreeCam(){
        const gs = this.gs, fc = this.freeCam;
        // Placing balls from above: F puts them down, as Esc and P do.
        if (gs.overhead.placing){ this.leave(); return; }
        if (fc.enabled){
            // Ball setup and manual cue own the camera; leave them their own way.
            if (gs.ballSetup.placeMode){ gs.ballSetup.exitPlaceMode(); return; }
            if (gs.cueStick.manualActive){
                gs.ui.log('Manual cue owns the camera — untick it in Cue settings to go back');
                return;
            }
            // Mid-placement: put the ball down but stay up in the air.
            if (fc.mode === 'place'){
                fc.mode = 'inspect';
                this.refreshButtons();
                gs.ui.log('Cue ball placed — still flying, F or Esc to come back');
                return;
            }
            this.leave();
            return;
        }
        if (!this.canEnterFreeCam()){
            if (gs.charging || gs.cueStick.pulling) gs.ui.log('Finish or cancel the shot before flying off');
            return;
        }
        // The orbit camera doesn't follow the overhead aim: put it there.
        if (gs.overhead.enabled) gs.aim.orbitTo(gs.overhead.aimAngle);
        this.enterCam('inspect');
        this.refreshButtons();
        gs.ui.log('Free cam — WASD/arrows or the pad to fly, drag to look around');
        gs.ui.log('F or Esc brings you back to the shot you left');
    }

    /** Ball in hand: the flying camera with the cue ball coming along. Drag it
        where you want it and exit to confirm. */
    togglePlaceCam(){
        const gs = this.gs, fc = this.freeCam;
        if (gs.ballSetup.placeMode){ gs.ballSetup.exitPlaceMode(); return; }
        if (gs.cueStick.manualActive){
            gs.ui.log('Manual cue is already flying — drag the cue ball from there');
            return;
        }
        if ((fc.enabled && fc.mode === 'place') || gs.overhead.placing === 'place'){
            this.leave();
            return;
        }
        if (!this.canPlaceCueBall()){
            gs.ui.log(gs.matchManager.active
                ? (gs.matchManager.snooker ? 'The cue ball only moves when it is in hand in the D'
                                           : 'The cue ball only moves with ball in hand, or when placing your break')
                : 'Wait for the cue ball to settle');
            return;
        }
        // Already up in the air on a look-around: just pick the ball up.
        if (fc.enabled){
            fc.mode = 'place';
            fc.setBounds(gs.placementBounds());
        } else {
            this.enterCam('place');
        }
        this.refreshButtons();
        if (gs.overhead.placing === 'place'){
            gs.ui.log(fc.bounds.d ? 'Cue ball in hand: drag it anywhere in the D, then Done Placing (or P) to confirm'
                                  : 'Ball in hand: drag the cue ball where you want it, then Done Placing (or P) to confirm');
            return;
        }
        gs.ui.log(fc.bounds.d ? 'Cue ball in hand: drag it anywhere in the D, then exit to confirm'
                              : 'Ball in hand — drag the cue ball where you want it, then exit to confirm');
    }

    /** Manual cue: the camera flies free while the stick is aimed by hand.
        It flies its own camera, so it leaves the overhead view. */
    setManualCue(on){
        const gs = this.gs, cs = gs.cueStick;
        const chk = document.getElementById('manualAimChk');
        if (chk.checked !== on) chk.checked = on;
        if (cs.manualAim === on) return;
        // The overhead view's aim, kept exactly.
        const overheadAim = gs.overhead.enabled ? gs.overhead.aimAngle : null;
        if (on && overheadAim !== null){
            gs.overhead.set(false);
            gs.ui.log('Manual cue flies its own camera: back to the 3D view');
        }
        cs.manualAim = on;
        if (on){
            // The stick keeps the current aim.
            cs.aimAngle = overheadAim !== null ? overheadAim : gs.game.controls.getAzimuthalAngle();
            this.enterCam('manual');
            this.refreshButtons();
            gs.ui.log('Manual cue — fly with WASD/E/Q or the pad, drag empty space to look. ' +
                      'Grab the stick: slide sideways to swing the aim, pull back for power, release to shoot.');
        } else {
            // Ball setup outranks manual cue and keeps the camera flying.
            if (gs.ballSetup.placeMode){
                this.freeCam.mode = 'setup';
            } else if (this.freeCam.enabled){
                this.exitCam();
                // Hand the stick's aim back to the camera.
                gs.aim.along(cs.aimAngle);
                this.refreshButtons();
            }
            gs.ui.log('Manual cue off — camera aims again');
        }
    }
}

export { CameraModes };
