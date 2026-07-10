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
    this.show('modeBtn');
    this.show('freecamBtn');
    this.show('cueBtn');
    this.show('mobileControls');
    this.show('spinControl');
    const btn = document.getElementById('playBtn');
    btn.textContent = 'Re-rack';
    btn.classList.add('small');
  }

  showMessage(title, body) {
    document.getElementById("message").children[0].textContent = title;
    document.getElementById("message").children[1].textContent = body;
    this.show('message');
    this.show('playBtn');
  }

  update(dt){
    if (this.strengthBar.visible) this.strengthBar.update(dt);
  }
}

export { GameUI };
