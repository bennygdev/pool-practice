/**
 * Camera modes. The orbit camera is the aim; FreeCam takes over for free
 * look, ball in hand, ball setup and manual cue.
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
        fly pad. */
    enterCam(mode){
        const gs = this.gs;
        gs.shotLines.clear();
        this.freeCam.enable(mode);
        // In a match a 9-ball break is placed behind the head string, the
        // snooker cue ball in hand in the D; otherwise anywhere. Ball setup
        // places any ball anywhere.
        this.freeCam.setBounds(mode === 'setup' ? null : gs.placementBounds());
        gs.ui.show('freecamControls');
        // The fly pad takes the spin pad's place.
        gs.ui.hide('mobileControls');
        gs.ui.hide('spinControl');
        gs.ui.hide('cuePanel');
    }

    /** Give the camera back and restore the aiming HUD. */
    exitCam(){
        const gs = this.gs;
        this.freeCam.disable();
        this.freeCam.setBounds(null);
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
        if (!this.freeCam.enabled) return;
        this.exitCam();
        this.refreshButtons();
        gs.ui.log(gs.canShoot ? 'Camera back on the shot — line it up' : 'Camera back on the table');
    }

    /** Keep the two camera buttons saying what the camera is doing. */
    refreshButtons(){
        const fc = this.freeCam;
        const looking = fc.enabled && fc.mode === 'inspect';
        const placing = fc.enabled && fc.mode === 'place';
        this.lookButton.textContent = looking ? 'Exit Cam' : 'Free Cam';
        this.lookButton.classList.toggle('active', looking);
        this.placeButton.textContent = placing ? 'Done Placing' : 'Place Ball';
        this.placeButton.classList.toggle('active', placing);
    }

    /** Free look: fly anywhere and come back to the shot you left. */
    toggleFreeCam(){
        const gs = this.gs, fc = this.freeCam;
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
        if (fc.enabled && fc.mode === 'place'){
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
        gs.ui.log(fc.bounds.d ? 'Cue ball in hand: drag it anywhere in the D, then exit to confirm'
                              : 'Ball in hand — drag the cue ball where you want it, then exit to confirm');
    }

    /** Manual cue: the camera flies free while the stick is aimed by hand. */
    setManualCue(on){
        const gs = this.gs, cs = gs.cueStick;
        const chk = document.getElementById('manualAimChk');
        if (chk.checked !== on) chk.checked = on;
        if (cs.manualAim === on) return;
        cs.manualAim = on;
        if (on){
            // The stick keeps the current aim.
            cs.aimAngle = gs.game.controls.getAzimuthalAngle();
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
