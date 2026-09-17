import { StrengthBar } from "./StrengthBar.js";

class GameUI{
  constructor() {
    this.strengthBar = new StrengthBar();
  }

  show(elmId) {
    document.getElementById(elmId).classList.remove('hide');
  }

  hide(elmId) {
    document.getElementById(elmId).classList.add('hide');
  }

  log(str) {
    const node = document.createElement('li');
    node.textContent = str;
    document.getElementsByClassName('gamelog')[0].appendChild(node);
  }

  showPracticeHud(){
    this.show('gamelog');
    this.show('helpBtn');
    this.show('exitBtn');
    this.show('modeBtn');
    this.show('freecamBtn');
    this.show('placeBallBtn');
    this.show('cueBtn');
    this.show('ghostBtn');
    this.show('parallelBtn');
    // Retired sight view: this.show('sightBtn');
    this.show('coachBtn');
    this.show('catalogBtn');
    this.show('templatesBtn');
    this.show('lessonBtn');
    this.show('timedBtn');
    this.show('clearBtn');
    this.show('mobileControls');
    this.show('spinControl');
    document.getElementById('playBtn').textContent = 'Play 8-ball';
    this.show('playBtn');
    this.show('play9Btn');
  }

  showMatchHud(){
    this.show('gamelog');
    this.show('helpBtn');
    this.show('exitBtn');
    this.show('cueBtn');
    this.show('ghostBtn');
    this.show('parallelBtn');
    // Retired sight view: this.show('sightBtn');
    this.show('coachBtn');
    // Free look touches nothing, so it stays available all match — walk round
    // the table on the AI's turn, or while the balls are still rolling.
    this.show('freecamBtn');
    // The break is the one shot a match and free practice share a toggle for.
    this.show('timedBtn');
    this.show('mobileControls');
    this.show('spinControl');
    this.show('matchHud');
    this.show('aiDiffWrap');
    // No re-rack, table swapping or ball setup mid-match. Placing the cue ball
    // is the referee's call — MatchManager puts that button up when it's legal.
    this.hide('playBtn');
    this.hide('play9Btn');
    // The 9-ball box comes up from MatchManager.updateHud when it is that game.
    this.hide('nineHud');
    this.hide('modeBtn');
    this.hide('placeBallBtn');
    this.hide('catalogBtn');
    this.hide('templatesBtn');
    this.hide('lessonBtn');
    this.hide('clearBtn');
    this.hide('ballCatalog');
    this.hide('templatesMenu');
  }

  /** Full-screen end-of-game overlay. `buttons` picks which actions it
      offers: re-rack for practice, rematch / exit-to-menu for a match. */
  showMessage(title, body, buttons = ['playBtn']) {
    document.getElementById("message").children[0].textContent = title;
    document.getElementById("message").children[1].textContent = body;
    this.show('message');
    buttons.forEach(id => this.show(id));
  }

  hideMessage(){
    this.hide('message');
    ['playAgainBtn', 'rematchBtn', 'msgMenuBtn'].forEach(id => this.hide(id));
  }

  /** Hide every in-game HUD element — used when returning to the main menu. */
  hideAllHud(){
    ['gamelog', 'helpBtn', 'helpModal', 'exitBtn', 'playBtn', 'play9Btn', 'clearBtn', 'modeBtn', 'freecamBtn',
     'placeBallBtn',
     'cueBtn', 'ghostBtn', 'parallelBtn', 'catalogBtn', 'templatesBtn', 'lessonBtn',
     'timedBtn',
     'coachBtn', 'coachPanel', 'ballCatalog', 'templatesMenu',
     'mobileControls', 'spinControl',
     'cuePanel', 'freecamControls', 'cancelBtn', 'matchHud', 'nineHud', 'aiDiffWrap']
      .forEach(id => this.hide(id));
    this.hideMessage();
  }

  update(dt){
    if (this.strengthBar.visible) this.strengthBar.update(dt);
  }
}

export { GameUI };
