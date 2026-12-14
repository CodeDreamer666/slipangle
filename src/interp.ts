// Smooth motion between physics steps. Physics runs at a fixed 120 steps a second, but the screen refreshes at its own
// rate (60, 75, 144 Hz, or less on a slow laptop). Without this, each frame shows the car where the last step left it,
// so some frames move it 2 steps and others 3: the car and the camera judder, which reads as lag or the car being
// pulled back. Here each car is drawn between its last two physics poses, by how far the clock is into the next step.
import { Mesh, PhysicsBody, Quaternion, Vector3 } from '@babylonjs/core';

interface Track { node: Mesh; body: () => PhysicsBody; prevP: Vector3; prevQ: Quaternion; curP: Vector3; curQ: Quaternion; shown: boolean; fresh: boolean; }

export class PoseLerp {
  private items: Track[] = [];
  add(node: Mesh, body: () => PhysicsBody) {
    const q = node.rotationQuaternion ?? Quaternion.Identity();
    this.items.push({ node, body, prevP: node.position.clone(), prevQ: q.clone(), curP: node.position.clone(), curQ: q.clone(), shown: false, fresh: true });
  }
  /** Before the physics steps of a frame: put the real (last physics) pose back, so the physics code never sees a
   *  drawn-in-between pose. A car that was just teleported (reset) keeps its new pose instead. */
  beginSteps() {
    for (const t of this.items) {
      const b = t.body();
      if (!b.disablePreStep) { t.fresh = true; t.shown = false; continue; } // reset in progress: the node is the truth
      if (t.shown) { t.node.position.copyFrom(t.curP); t.node.rotationQuaternion!.copyFrom(t.curQ); t.shown = false; }
    }
  }
  /** Just before each physics step: remember the pose it starts from. */
  beforeStep() {
    for (const t of this.items) {
      const q = t.node.rotationQuaternion; if (!q) continue;
      t.prevP.copyFrom(t.node.position); t.prevQ.copyFrom(q);
    }
  }
  /** After the steps of a frame: store the real pose, then draw the car part of the way from the previous pose. */
  endSteps(alpha: number, stepped: boolean) {
    for (const t of this.items) {
      const n = t.node, q = n.rotationQuaternion;
      if (!q || !n.isEnabled()) continue;
      if (stepped || t.fresh) { t.curP.copyFrom(n.position); t.curQ.copyFrom(q); }
      if (t.fresh) { t.prevP.copyFrom(t.curP); t.prevQ.copyFrom(t.curQ); t.fresh = false; }
      if (!t.body().disablePreStep) continue;
      // a jump of more than a few metres in one step is a teleport (put back on track), not motion
      if (Vector3.DistanceSquared(t.prevP, t.curP) > 25) { t.prevP.copyFrom(t.curP); t.prevQ.copyFrom(t.curQ); }
      Vector3.LerpToRef(t.prevP, t.curP, alpha, n.position);
      Quaternion.SlerpToRef(t.prevQ, t.curQ, alpha, q);
      t.shown = true;
    }
  }
}
