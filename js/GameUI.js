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
    this.show('help');
    this.show('exitBtn');
    this.show('modeBtn');
    this.show('freecamBtn');
    this.show('cueBtn');
    this.show('trainerBtn');
    this.show('mobileControls');
    this.show('spinControl');
    const btn = document.getElementById('playBtn');
    btn.textContent = 'Re-rack';
    btn.classList.add('small');
    this.show('playBtn');
  }

  showMatchHud(){
    this.show('gamelog');
    this.show('help');
    this.show('exitBtn');
    this.show('cueBtn');
    this.show('trainerBtn');
    this.show('mobileControls');
    this.show('spinControl');
    this.show('matchHud');
    this.show('aiDiffWrap');
    // No re-rack, table swapping or ball-in-hand camera mid-match.
    this.hide('playBtn');
    this.hide('modeBtn');
    this.hide('freecamBtn');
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
    this.hide('rematchBtn');
    this.hide('msgMenuBtn');
  }

  /** Hide every in-game HUD element — used when returning to the main menu. */
  hideAllHud(){
    ['gamelog', 'help', 'exitBtn', 'playBtn', 'modeBtn', 'freecamBtn',
     'cueBtn', 'trainerBtn', 'trainerDot', 'mobileControls', 'spinControl',
     'cuePanel', 'freecamControls', 'cancelBtn', 'matchHud', 'aiDiffWrap']
      .forEach(id => this.hide(id));
    this.hideMessage();
  }

  update(dt){
    if (this.strengthBar.visible) this.strengthBar.update(dt);
  }
}

export { GameUI };
