import * as THREE from '../../libs/three137/three.module.js';
import { Ball } from '../physics/Ball.js';

/**
 * Lines on the cloth: the A key's shot (cue-ball path, object-ball path and
 * ghost ball) or snooker escape, and the coach's plan, with soft zones where
 * the balls should come to rest.
 */
class ShotLines {
    constructor(game){
        this.game = game;
        this.group = new THREE.Group();
        this.group.visible = false;
        game.scene.add(this.group);
    }

    /** Draw a recommended shot, shown only with the aiming lines on (T). */
    drawShot(shot){
        this.addLine(shot.cuePath, 0xffffff);
        this.addLine(shot.objectPath, 0x00ff88);
        this.addGhost(shot.cuePath[1], 0x00ff88);
        this.group.visible = this.game.cueball.showTargetLine;
    }

    /** Draw a snooker escape (EscapeSearch): the cue ball's route off the
        cushions, the ghost ball where it meets the ball, and where both
        should stop. Shown only with the aiming lines on (T). */
    drawEscape(escape){
        this.addLine(escape.cuePath, 0xffffff);
        this.addGhost(escape.contact, 0x00ff88);
        if (escape.cueRest) this.addZone(escape.cueRest, 0xffcc33);
        if (escape.objRest) this.addZone(escape.objRest, 0x00ff88);
        this.group.visible = this.game.cueball.showTargetLine;
    }

    /** Draw a coach recommendation: its paths plus soft zones for the
        predicted resting places. Ignores the aim-line toggle. */
    drawAdvice(advice){
        this.clear();
        if (advice.cuePath) this.addLine(advice.cuePath, 0xffffff);
        if (advice.objectPath) this.addLine(advice.objectPath, 0x00ff88);
        if (advice.ghost) this.addGhost(advice.ghost, 0x00ff88);
        // The rest predictions are analytic, so draw them as areas.
        if (advice.cueRest) this.addZone(advice.cueRest, 0xffcc33);
        if (advice.objRest) this.addZone(advice.objRest, 0x00ff88);
        this.group.visible = this.group.children.length > 0;
    }

    /** Draw only where a coach's pot plan wants the cue ball: the yellow
        zone after this shot, a fainter one after the next ball. Ignores the
        aim-line toggle. */
    drawZones(advice){
        this.clear();
        if (advice.cueRest) this.addZone(advice.cueRest, 0xffcc33);
        for (const p of advice.laterRests || []) this.addZone(p, 0xdddddd, 0.12, 0.08);
        this.group.visible = this.group.children.length > 0;
    }

    /** Wireframe ball marking a required cue-ball position. */
    addGhost(p, color){
        const ghost = new THREE.Mesh(
            new THREE.SphereGeometry(Ball.RADIUS, 12, 12),
            new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.4 })
        );
        ghost.position.set(p.x, Ball.RADIUS, p.z);
        this.group.add(ghost);
    }

    /** A soft disc on the cloth: "the ball should end up around here". */
    addZone(p, color, radius = 0.16, opacity = 0.16){
        const disc = new THREE.Mesh(
            new THREE.CircleGeometry(radius, 24),
            new THREE.MeshBasicMaterial({ color, transparent: true, opacity,
                                          depthWrite: false, side: THREE.DoubleSide })
        );
        disc.rotation.x = -Math.PI / 2;
        disc.position.set(p.x, 0.004, p.z);
        this.group.add(disc);

        const ring = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(
                Array.from({ length: 33 }, (_, i) => {
                    const a = (i / 32) * Math.PI * 2;
                    return new THREE.Vector3(p.x + Math.cos(a) * radius, 0.005,
                                             p.z + Math.sin(a) * radius);
                })),
            new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 })
        );
        this.group.add(ring);
    }

    addLine(points2D, color){
        const pts = points2D.map(p => new THREE.Vector3(p.x, Ball.RADIUS, p.z));
        const geometry = new THREE.BufferGeometry().setFromPoints(pts);
        const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color }));
        this.group.add(line);
    }

    setVisible(value){
        this.group.visible = value && this.group.children.length > 0;
    }

    clear(){
        while (this.group.children.length){
            const child = this.group.children.pop();
            this.group.remove(child);
            if (child.geometry) child.geometry.dispose();
            if (child.material) child.material.dispose();
        }
        this.group.visible = false;
    }
}

export { ShotLines };
