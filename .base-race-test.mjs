import { HavokPlugin, Matrix, Mesh as Mesh$1, NullEngine, PhysicsBody, PhysicsMotionType, PhysicsRaycastResult, PhysicsShapeBox, PhysicsShapeContainer, PhysicsShapeCylinder, Quaternion, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import HavokPhysics from "@babylonjs/havok";
import fs from "node:fs";
// src/carModel.ts
const CAR = {
	wheelR: .36,
	frontZ: 1.8,
	rearZ: -1.8,
	frontX: .8,
	rearX: .78,
	frontW: .3,
	rearW: .4,
	wheelY: .36
};
// src/vehicle.ts
/** Velocity change in one crash (m/s, added up over ~0.15 s) that leaves the body unharmed, and the body damage per m/s past it. */
const BODY_HIT_FREE = 3;
const BODY_PER_DV = .03;
const MASK = {
	CAR: 1,
	PARTS: 2,
	WALL: 4,
	PROPS: 8,
	GROUND: 16,
	GHOST: 32
};
const RHO = 1.225;
const MASS = 800;
const P_MAX = 746e3;
const RATIOS = [
	17.2,
	12.58,
	10.1,
	8.43,
	7.17,
	6.17,
	5.36,
	4.56
];
/** Shift up when the engine passes UPSHIFT_RPM; drop a gear once the gear below would run under DOWNSHIFT_RPM. */
const UPSHIFT_RPM = 11900;
const DOWNSHIFT_RPM = 11600;
const REV_LIMIT = 12400;
const CLA = 4.6;
const CDA = .92;
const FRONT_AERO = .44;
/** Default brake bias, the share of braking on the front axle. */
const BIAS_DEF = .58;
/** Total brake torque over one front and one rear wheel (N·m). */
const BRAKE_T = 8400;
const MU0 = 1.75;
const ALPHA_P = .095;
const KAPPA_P = .1;
const REAR_MU = 1.08;
const ALPHA_PR = .085;
const MF_B = 1.1;
const MF_C = 1.85;
const MF_E = .15;
const L_REST = .12;
const SURF_MU = {
	road: 1,
	kerb: 1,
	grass: .58,
	gravel: .42,
	runoff: .92,
	sand: .45
};
const ARCADE_MU = {
	road: 1,
	kerb: 1,
	grass: .8,
	gravel: .7,
	runoff: .95,
	sand: .72
};
const SURF_DRAG = {
	road: [
		0,
		0,
		0
	],
	kerb: [
		0,
		0,
		0
	],
	grass: [
		250,
		0,
		250
	],
	gravel: [
		140,
		62,
		1800
	],
	runoff: [
		60,
		4,
		260
	],
	sand: [
		180,
		45,
		1300
	]
};
function mf(s) {
	const bs = MF_B * s;
	return Math.sin(MF_C * Math.atan(bs - MF_E * (bs - Math.atan(bs))));
}
var Vehicle = class {
	scene;
	vis;
	track;
	aids;
	body;
	wheels = [];
	gear = 1;
	rpm = 4e3;
	shiftTimer = 0;
	reverse = false;
	steer = 0;
	steerInput = 0;
	tcActive = false;
	absActive = false;
	speed = 0;
	fwdSpeed = 0;
	gLong = 0;
	gLat = 0;
	gNow = 0;
	aeroF = 1;
	aeroR = 1;
	dragMul = 1;
	airTime = 0;
	tow = 1;
	/** Arcade driving (the player): the car goes where it is pointed; wheel lock, wheelspin and slides are handled for
	*  you, and a small mistake never spins the car. */
	arcade = false;
	/** Tyre grip for this compound in this weather (1 = medium tyre on a dry track). */
	gripMul = 1;
	/** Upgrades: engine power, brake force, downforce, drag, and how much drive is lost during a gear change. */
	powerMul = 1;
	brakeMul = 1;
	downMul = 1;
	dragUp = 1;
	shiftDip = .7;
	/** How badly the main body (tub, sidepods, engine cover, floor) is smashed, 0 to 1. A smashed body loses power and
	*  downforce. It only goes back to 0 on a reset or a repair. */
	bodyDamage = 0;
	/** Crumples the body meshes where they are hit (player's car only). */
	dents = null;
	/** Called when the body damage crosses a step (0.3, 0.6, 0.9). */
	onBodyDamage = null;
	hitAcc = 0;
	hitPeak = 0;
	rDes = 0;
	/** Front share of the braking force, like the BB dial on a real wheel (0.52 to 0.66). */
	brakeBias = BIAS_DEF;
	/** Pit lane speed limiter: holds the car at 80 km/h. */
	pitLimiter = false;
	/** Gearbox in neutral: the engine revs freely and drives nothing. */
	neutral = false;
	/** Tyre surface temperatures in °C (FR, FL, RR, RL): a simple estimate from tyre slip and speed, for the screen. */
	tyreT = [
		70,
		70,
		70,
		70
	];
	detached = /* @__PURE__ */ new Set();
	looseBodies = [];
	onImpact = null;
	onDetach = null;
	onScrape = null;
	scrapeLevel = 0;
	odo = 0;
	/** parts can break off (off for AI cars in a race, so a nudge does not end their race) */
	damage = true;
	/** How hard a hit must be to break a part off. 1 in the crash test; higher in time trial and races, where a kerb
	*  or a small nudge should not rip a wing off. */
	toughness = 1;
	onCarHit = null;
	scrapeHold = 0;
	nRpm = 4e3;
	velHist = [];
	shapes = [];
	ray = new PhysicsRaycastResult();
	tmp = {
		m: new Matrix(),
		q: new Quaternion()
	};
	lastImpactT = -1;
	time = 0;
	frozen = false;
	revHold = 0;
	dbgNoLat = false;
	orig = /* @__PURE__ */ new Map();
	constructor(scene, vis, track, aids) {
		this.scene = scene;
		this.vis = vis;
		this.track = track;
		this.aids = aids;
		const root = vis.root;
		root.rotationQuaternion = Quaternion.Identity();
		for (const n of [
			vis.nose,
			vis.frontWing,
			vis.rearWing,
			...vis.wheels.map((w) => w.pivot)
		]) this.orig.set(n, {
			parent: n.parent,
			pos: n.position.clone(),
			rot: n.rotation.clone(),
			quat: n.rotationQuaternion?.clone() ?? null
		});
		this.body = new PhysicsBody(root, PhysicsMotionType.DYNAMIC, false, scene);
		const defs = [
			[
				"mono",
				new Vector3(0, .47, .2),
				new Vector3(.8, .46, 2.2)
			],
			[
				"engine",
				new Vector3(0, .45, -1.6),
				new Vector3(.62, .48, 1.4)
			],
			[
				"pods",
				new Vector3(0, .33, -.45),
				new Vector3(1.52, .38, 1.9)
			],
			[
				"floor",
				new Vector3(0, .095, -.35),
				new Vector3(1.5, .07, 3.2)
			],
			[
				"hoop",
				new Vector3(0, .9, -.75),
				new Vector3(.3, .38, .7)
			],
			[
				"nose",
				new Vector3(0, .36, 2.25),
				new Vector3(.42, .28, 1.6)
			],
			[
				"frontWing",
				new Vector3(0, .2, 2.86),
				new Vector3(1.95, .24, .6)
			],
			[
				"rearWing",
				new Vector3(0, .74, -2.45),
				new Vector3(1.04, .66, .62)
			]
		];
		for (const [key, pos, ext] of defs) this.shapes.push({
			key,
			shape: this.makeBox(pos, ext, key),
			pos,
			ext
		});
		vis.wheels.forEach((wv, i) => {
			const W = wv.front ? CAR.frontW : CAR.rearW;
			const x = (wv.front ? CAR.frontX : CAR.rearX) * (wv.left ? -1 : 1);
			const z = wv.front ? CAR.frontZ : CAR.rearZ;
			const staticComp = .016;
			this.wheels.push({
				front: wv.front,
				left: wv.left,
				hard: new Vector3(x, CAR.wheelY + L_REST - staticComp, z),
				R: CAR.wheelR,
				W,
				I: 1.3,
				k: wv.front ? 115e3 : 135e3,
				c: wv.front ? 5200 : 6e3,
				omega: 0,
				angle: 0,
				comp: staticComp,
				prevComp: staticComp,
				load: 0,
				contact: false,
				surface: "road",
				hint: 0,
				slipA: 0,
				slipK: 0,
				fx: 0,
				fy: 0,
				brakeScale: 1,
				attached: true,
				contactPoint: new Vector3(),
				contactNormal: new Vector3(0, 1, 0),
				kerbPhase: 0
			});
			const key = [
				"wFR",
				"wFL",
				"wRR",
				"wRL"
			][i];
			const pos = new Vector3(x, CAR.wheelY + .09, z);
			const ext = new Vector3(W + .02, .5, .66);
			this.shapes.push({
				key,
				shape: this.makeBox(pos, ext, key, MASK.WALL | MASK.PROPS | MASK.PARTS | MASK.CAR),
				pos,
				ext
			});
		});
		this.rebuildShape();
		this.body.setCollisionCallbackEnabled(true);
		this.body.getCollisionObservable().add((e) => this.onCollision(e));
	}
	/** A retired car (DNF) is a ghost: other cars drive through it, while it still sits on the ground and walls. */
	ghost = false;
	setGhost(on) {
		if (this.ghost === on) return;
		this.ghost = on;
		const m = on ? MASK.GHOST : MASK.CAR;
		for (const s of this.shapes) s.shape.filterMembershipMask = m;
		if (this.body.shape) this.body.shape.filterMembershipMask = m;
	}
	makeBox(pos, ext, key, collide = MASK.WALL | MASK.PROPS | MASK.PARTS | MASK.GROUND | MASK.CAR) {
		const s = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), ext, this.scene);
		s.material = {
			friction: key === "floor" ? .32 : .45,
			restitution: .12
		};
		s.filterMembershipMask = MASK.CAR;
		s.filterCollideMask = collide;
		return s;
	}
	rebuildShape() {
		const c = new PhysicsShapeContainer(this.scene);
		for (const s of this.shapes) if (!this.detached.has(s.key)) c.addChild(s.shape, s.pos, Quaternion.Identity());
		c.filterMembershipMask = this.ghost ? MASK.GHOST : MASK.CAR;
		const old = this.body.shape;
		const lv = this.body.getLinearVelocity(), av = this.body.getAngularVelocity();
		this.body.shape = c;
		const lost = (this.detached.has("frontWing") ? 8 : 0) + (this.detached.has("rearWing") ? 7 : 0) + (this.detached.has("nose") ? 10 : 0) + [
			"wFR",
			"wFL",
			"wRR",
			"wRL"
		].filter((k) => this.detached.has(k)).length * 14;
		const m = MASS - lost;
		this.body.setMassProperties({
			mass: m,
			centerOfMass: new Vector3(0, .3, -.15),
			inertia: new Vector3(1250 / m, 1400 / m, 240 / m),
			inertiaOrientation: Quaternion.Identity()
		});
		this.body.setLinearVelocity(lv);
		this.body.setAngularVelocity(av);
		if (old && old !== c) old.dispose?.();
		this.body.setLinearDamping(0);
		this.body.setAngularDamping(.03);
	}
	reset(pos, heading, speed = 0, keepDamage = false) {
		this.setGhost(false);
		if (!keepDamage) {
			for (const l of this.looseBodies) l.body?.dispose();
			this.looseBodies = [];
			this.restoreParts();
			this.detached.clear();
			this.aeroF = this.aeroR = this.dragMul = 1;
			this.bodyDamage = 0;
			this.dents?.repair();
		}
		this.airTime = 0;
		const root = this.vis.root;
		root.position.copyFrom(pos);
		root.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
		this.body.disablePreStep = false;
		this.rebuildShape();
		root.computeWorldMatrix(true);
		this.scene.getPhysicsEngine()?.getPhysicsPlugin?.()?.setPhysicsBodyTransformation?.(this.body, root);
		const fwd = new Vector3(Math.sin(heading), 0, Math.cos(heading));
		this.body.setLinearVelocity(fwd.scale(speed));
		this.body.setAngularVelocity(Vector3.Zero());
		for (const w of this.wheels) {
			w.omega = speed / w.R;
			if (!keepDamage) w.attached = true;
			w.comp = .016;
			w.brakeScale = 1;
		}
		this.gear = speed > 0 ? this.gearFor(speed) : 1;
		this.reverse = false;
		this.steer = 0;
		this.pitLimiter = false;
		this.neutral = false;
		this.tyreT = [
			70,
			70,
			70,
			70
		];
		this.velHist = [];
		this.lastImpactT = -1;
		this.scene.onAfterPhysicsObservable.addOnce(() => {
			this.body.disablePreStep = true;
		});
	}
	/** A repair while driving: every broken part goes back on at once and the car keeps its speed and place. */
	repairInPlace() {
		for (const l of this.looseBodies) l.body?.dispose();
		this.looseBodies = [];
		this.restoreParts();
		this.detached.clear();
		this.aeroF = this.aeroR = this.dragMul = 1;
		this.bodyDamage = 0;
		this.dents?.repair();
		this.rebuildShape();
		for (const w of this.wheels) {
			if (!w.attached) {
				w.attached = true;
				w.omega = this.fwdSpeed / w.R;
				w.comp = .016;
			}
			w.brakeScale = 1;
		}
	}
	/** Put every part back on the car with its original local transform. */
	restoreParts() {
		for (const [n, o] of this.orig) {
			n.parent = o.parent;
			n.position.copyFrom(o.pos);
			if (o.quat) n.rotationQuaternion = o.quat.clone();
			else {
				n.rotationQuaternion = null;
				n.rotation.copyFrom(o.rot);
			}
		}
		for (const w of this.vis.wheels) for (const a of w.arms) a.setEnabled(true);
		for (const n of this.orig.keys()) n.setEnabled(true);
	}
	/** Clear away parts that broke off more than maxAge seconds ago (time trial and race), so the debris does not
	*  lie around the track as odd floating shapes. The parts come back on the car when it is reset. */
	tidyLooseParts(maxAge) {
		for (const l of this.looseBodies) {
			if (!l.body || this.time - l.t < maxAge) continue;
			l.body.dispose();
			l.body = null;
			l.node.setEnabled(false);
		}
	}
	gearFor(v) {
		for (let g = 1; g <= 8; g++) if (v / CAR.wheelR * RATIOS[g - 1] * 60 / (2 * Math.PI) < 11200) return g;
		return 8;
	}
	/** Called before each fixed physics substep. */
	preStep(dt, inp) {
		this.time += dt;
		this.dents?.update(this.time);
		this.hitAcc *= Math.exp(-dt / .15);
		this.hitPeak = Math.min(this.hitPeak, this.hitAcc);
		const body = this.body;
		const root = this.vis.root;
		root.computeWorldMatrix(true);
		const M = root.getWorldMatrix();
		const up = Vector3.TransformNormal(Vector3.Up(), M).normalize();
		const fwd = Vector3.TransformNormal(Vector3.Forward(), M).normalize();
		const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
		const v = body.getLinearVelocity();
		const w = body.getAngularVelocity();
		const com = Vector3.TransformCoordinates(new Vector3(0, .3, -.15), M);
		this.speed = v.length();
		this.fwdSpeed = Vector3.Dot(v, fwd);
		const pe = this.scene.getPhysicsEngine();
		let throttle = inp.throttle, brake = inp.brake;
		if (this.pitLimiter) throttle = Math.min(throttle, Math.max(0, (80 / 3.6 - this.fwdSpeed) * .8));
		if (this.reverse) {
			const t = throttle;
			throttle = brake;
			brake = t;
			if (inp.throttle > .1 && Math.abs(this.fwdSpeed) < 1) this.reverse = false;
		} else if (!inp.noReverse && inp.brake > .5 && inp.throttle < .1 && Math.abs(this.fwdSpeed) < .6) {
			this.revHold += dt;
			if (this.revHold > .35) this.reverse = true;
		} else this.revHold = 0;
		const vAbs = Math.max(0, this.fwdSpeed);
		const maxSteer = .34 / (1 + vAbs * .045) + .035;
		let target = inp.steer * maxSteer;
		if (this.arcade) {
			this.aids.steering = true;
			this.aids.abs = true;
			this.aids.tc = true;
		}
		if (this.aids.steering) {
			const vr = Vector3.Dot(v, right);
			const yawRate = Vector3.Dot(w, up);
			const L = CAR.frontZ - CAR.rearZ;
			const vC = Math.max(4, vAbs);
			const aMax = 1.05 * MU0 * (9.81 + .6 * vAbs * vAbs * CLA / MASS) * (brake > .3 ? .9 : 1);
			const rDes = inp.steer * Math.min(maxSteer * vC / L, aMax * this.gripMul / vC);
			this.rDes = rDes;
			const blend = Math.min(1, Math.max(0, (vAbs - 6) / 8));
			const ff = rDes * L / vC;
			const fb = .15 * (rDes - yawRate);
			target = target + blend * (ff + fb - target);
			const vFrontLat = vr + yawRate * CAR.frontZ;
			const beta = Math.atan2(vFrontLat, Math.max(5, vAbs));
			target = Math.max(beta - ALPHA_P * 1.15, Math.min(beta + ALPHA_P * 1.15, target));
			target = Math.max(-.42, Math.min(.42, target));
		}
		const rate = 7 * dt;
		this.steer += Math.max(-rate, Math.min(rate, target - this.steer));
		const rearOmega = (this.wheels[2].omega + this.wheels[3].omega) / 2;
		const ratio = this.reverse ? 12 : RATIOS[this.gear - 1];
		let engOmega = Math.abs(rearOmega) * ratio;
		const idle = 8e3 * Math.PI / 60;
		const clutchSlip = engOmega < idle * 1.6;
		if (clutchSlip) engOmega = idle * 1.6 + throttle * idle * .6;
		this.rpm = engOmega * 60 / (2 * Math.PI);
		this.shiftTimer = Math.max(0, this.shiftTimer - dt);
		if (!this.reverse && this.shiftTimer <= 0) {
			const spinning = Math.abs(rearOmega) * CAR.wheelR > Math.abs(this.speed) * 1.25 + 3;
			const roadRpm = (g) => Math.abs(this.fwdSpeed) / CAR.wheelR * RATIOS[g - 1] * 60 / (2 * Math.PI);
			if ((roadRpm(this.gear) > UPSHIFT_RPM || this.rpm > 12300) && this.gear < 8 && !spinning) {
				this.gear++;
				this.shiftTimer = .03;
			} else if (this.gear > 1 && roadRpm(this.gear - 1) < (throttle > .3 ? 10600 : DOWNSHIFT_RPM) && !clutchSlip) {
				this.gear--;
				this.shiftTimer = .05;
			}
		}
		let tEng = this.powerMul * (1 - .35 * this.bodyDamage) * Math.min(640, P_MAX / Math.max(engOmega, 400));
		tEng *= Math.max(0, Math.min(1, (REV_LIMIT - this.rpm) / 200));
		let driveT = tEng * throttle * ratio * .93;
		if (this.shiftTimer > 0) driveT *= this.shiftDip;
		if (throttle < .05 && !clutchSlip) driveT = -51.2 * ratio * Math.min(1, this.rpm / 9e3);
		if (this.reverse) driveT = -Math.abs(driveT) * (throttle > .05 ? 1 : 0) * .22;
		if (this.neutral && !this.reverse) {
			driveT = 0;
			this.nRpm += (4e3 + throttle * 8e3 - this.nRpm) * Math.min(1, dt * (throttle > .05 ? 5 : 2.5));
			this.rpm = this.nRpm;
		} else this.nRpm = this.rpm;
		this.tcActive = false;
		const vAir = Math.max(0, this.fwdSpeed);
		const q = .5 * RHO * vAir * vAir;
		const upright = Math.max(0, up.y);
		const aeroScale = upright * upright * (this.airTime > .08 ? .12 : 1);
		const bodyAero = 1 - .3 * this.bodyDamage;
		const dfF = q * CLA * this.downMul * FRONT_AERO * this.aeroF * aeroScale * bodyAero, dfR = q * CLA * this.downMul * .56 * this.aeroR * aeroScale * bodyAero;
		const pF = Vector3.TransformCoordinates(new Vector3(0, .3, CAR.frontZ), M);
		const pR = Vector3.TransformCoordinates(new Vector3(0, .3, CAR.rearZ), M);
		body.applyImpulse(up.scale(-dfF * dt), pF);
		body.applyImpulse(up.scale(-dfR * dt), pR);
		const sp = this.speed;
		if (sp > .1) body.applyImpulse(v.scale(-.5 * RHO * CDA * this.dragMul * this.dragUp * this.tow * sp * dt), com);
		this.absActive = false;
		let anyContact = false;
		for (const wh of this.wheels) {
			if (!wh.attached) continue;
			const hard = Vector3.TransformCoordinates(wh.hard, M);
			const rayLen = L_REST + wh.R;
			const to = hard.add(up.scale(-rayLen));
			pe.raycastToRef(hard, to, this.ray, { collideWith: MASK.GROUND });
			wh.prevComp = wh.comp;
			if (!this.ray.hasHit) {
				wh.contact = false;
				wh.comp = 0;
				wh.load = 0;
				this.spinFree(wh, dt, wh.front ? 0 : driveT / 2, brake);
				continue;
			}
			const hitDist = Vector3.Distance(hard, this.ray.hitPointWorld);
			const qy = this.track.query(this.ray.hitPointWorld.x, this.ray.hitPointWorld.z, wh.hint);
			wh.hint = qy.i;
			wh.surface = qy.surface;
			let bump = 0;
			if (qy.surface === "kerb") {
				wh.kerbPhase += Math.abs(this.fwdSpeed) * dt;
				bump = .016 + .006 * Math.sin(wh.kerbPhase * Math.PI * 2 / 1);
			} else if (qy.surface === "gravel" || qy.surface === "sand") bump = .004 * Math.sin(this.time * 90 + wh.hard.x * 10);
			else if (qy.surface === "grass") bump = .006 * Math.sin(this.time * 31 + wh.hard.z * 7);
			wh.comp = Math.max(0, rayLen - hitDist + bump);
			if (wh.comp <= 0) {
				wh.contact = false;
				wh.load = 0;
				this.spinFree(wh, dt, wh.front ? 0 : driveT / 2, brake);
				continue;
			}
			wh.contact = true;
			anyContact = true;
			const n = this.ray.hitNormalWorld.clone().normalize();
			wh.contactNormal.copyFrom(n);
			wh.contactPoint.copyFrom(this.ray.hitPointWorld);
			const compVel = (wh.comp - wh.prevComp) / dt;
			let Fz = wh.k * wh.comp + wh.c * compVel;
			if (wh.comp > .085) Fz += (wh.comp - .085) * 9e5;
			Fz = Math.max(0, Math.min(Fz, 6e4));
			wh.load = Fz;
			const cp = this.ray.hitPointWorld;
			const r = cp.subtract(com);
			const vc = v.add(Vector3.Cross(w, r));
			const st = wh.front ? this.steer : 0;
			const cs = Math.cos(st), sn = Math.sin(st);
			let wf = fwd.scale(cs).add(right.scale(sn));
			wf = wf.subtract(n.scale(Vector3.Dot(wf, n))).normalize();
			const wr = Vector3.Cross(n, wf).normalize();
			const vLong = Vector3.Dot(vc, wf), vLat = Vector3.Dot(vc, wr);
			const denom = Math.max(Math.abs(vLong), 3);
			const tanA = vLat / denom;
			wh.slipA = Math.atan(tanA);
			let mu = MU0 * (1 - .1 * (Fz / 3e3 - 1));
			mu = Math.max(1.15, Math.min(1.95, mu)) * (this.arcade ? ARCADE_MU : SURF_MU)[wh.surface] * (wh.front ? 1 : REAR_MU) * this.gripMul;
			const aP = wh.front ? ALPHA_P : ALPHA_PR;
			const bMax = BRAKE_T * this.brakeMul * (wh.front ? this.brakeBias : 1 - this.brakeBias);
			let bT = brake * bMax;
			const abs = this.aids.abs && bT > 0;
			const syRaw = Math.abs(tanA) / (wh.front ? ALPHA_P : ALPHA_PR), syA = Math.min(1, syRaw);
			const kTarget = KAPPA_P * .95 * Math.sqrt(Math.max(.12, 1 - syA * syA));
			let absCut = 0;
			const tc = this.aids.tc && !wh.front && throttle > .05 && !this.reverse;
			const tD = wh.front ? 0 : driveT / 2;
			const N = 10, h = dt / N;
			let sFx = 0, sFy = 0;
			for (let it = 0; it < N; it++) {
				const kappa = (wh.omega * wh.R - vLong) / denom;
				const sx = kappa / KAPPA_P, sy = tanA / aP;
				const s = Math.hypot(sx, sy);
				let fx = 0, fy = 0;
				if (s > 1e-6) {
					const F = mu * Fz * mf(s);
					fx = F * sx / s;
					fy = -F * sy / s;
				}
				if (Math.abs(vLong) < 1.5) fy = Math.max(-mu * Fz, Math.min(mu * Fz, fy - vLat * 400));
				let tDi = tD;
				if (tc && tD > 0 && syRaw > 1.1) {
					tDi = 0;
					this.tcActive = true;
				} else if (tc && tD > 0 && kappa > kTarget) {
					tDi = Math.min(tD, Math.max(0, fx * wh.R));
					this.tcActive = true;
				}
				let T = tDi - fx * wh.R;
				const om0 = wh.omega;
				wh.omega += T / wh.I * h;
				let bTi = bT;
				if (abs && kappa < -kTarget) {
					bTi = 0;
					absCut++;
				}
				if (bTi > 0) {
					const dOm = bTi / wh.I * h;
					if (Math.abs(wh.omega) <= dOm) wh.omega = 0;
					else wh.omega -= Math.sign(wh.omega) * dOm;
				}
				if (om0 !== 0 && Math.sign(wh.omega) !== Math.sign(om0) && bTi > 0) wh.omega = 0;
				sFx += fx;
				sFy += fy;
				wh.slipK = kappa;
			}
			if (absCut > 0 && brake > .1) this.absActive = true;
			const Fx = sFx / N, Fy = this.dbgNoLat ? 0 : sFy / N;
			wh.fx = Fx;
			wh.fy = Fy;
			const slipP = Math.abs(Fx * (wh.omega * wh.R - vLong)) + Math.abs(Fy * vLat);
			const ti = this.wheels.indexOf(wh);
			const tt = this.tyreT[ti];
			this.tyreT[ti] = tt + dt * ((slipP + .02 * Fz * Math.abs(vLong)) / 2600 - (tt - 30) * (.02 + Math.abs(vLong) * .0012));
			const [d0, d1, dMax] = SURF_DRAG[wh.surface];
			const surfDrag = Math.min(dMax, d0 + d1 * Math.abs(vLong));
			const roll = (.012 * Fz + surfDrag) * Math.sign(vLong) * Math.min(1, Math.abs(vLong));
			const F = wf.scale(Fx - roll).add(wr.scale(Fy)).add(n.scale(Fz));
			body.applyImpulse(F.scale(dt), cp);
			wh.angle += wh.omega * dt;
		}
		if (this.arcade && anyContact && vAbs > 7 && !this.reverse) {
			const v2 = body.getLinearVelocity(), w2 = body.getAngularVelocity();
			const vr = Vector3.Dot(v2, right), yawRate = Vector3.Dot(w2, up);
			const k = Math.min(1, dt * 7);
			const bMax = Math.tan(.07) * vAbs;
			if (Math.abs(vr) > bMax) body.setLinearVelocity(v2.subtract(right.scale((vr - Math.sign(vr) * bMax) * k)));
			const lim = Math.abs(this.rDes) * 1.12 + .06;
			if (Math.abs(yawRate) > lim) body.setAngularVelocity(w2.subtract(up.scale((yawRate - Math.sign(yawRate) * lim) * k)));
		}
		this.odo += sp * dt;
		const plankY = Vector3.TransformCoordinates(new Vector3(0, .06, -.3), M).y;
		const roughness = sp > 30 ? .014 * Math.max(0, Math.sin(this.odo * .31) * Math.sin(this.odo * 1.73 + .6)) * Math.min(1, (sp - 30) / 30) : 0;
		const kerbHit = sp > 36 && this.wheels.some((x) => x.attached && x.contact && x.surface === "kerb" && x.comp > .09);
		const gap = plankY - roughness;
		const touching = sp > 25 && (gap < .016 || kerbHit || plankY < 0);
		this.scrapeHold = touching ? .05 + Math.random() * .04 : Math.max(0, this.scrapeHold - dt);
		this.scrapeLevel = this.scrapeHold > 0 && sp > 25 ? Math.min(1, (sp - 20) / 55) : 0;
		if (this.scrapeLevel > 0 && this.onScrape) {
			const z = [
				.95,
				-.3,
				-1.35
			][Math.random() * 3 | 0];
			this.onScrape(Vector3.TransformCoordinates(new Vector3((Math.random() - .5) * .25, .03, z), M), this.scrapeLevel);
		}
		this.airTime = anyContact ? 0 : this.airTime + dt;
	}
	spinFree(wh, dt, T, brake) {
		wh.omega += T / (wh.I * 2) * dt;
		if (brake > 0) wh.omega *= Math.max(0, 1 - brake * dt * 30);
		wh.omega *= 1 - dt * .3;
		wh.omega = Math.max(-400, Math.min(400, wh.omega));
		wh.angle += wh.omega * dt;
		wh.slipK = 0;
		wh.slipA = 0;
		wh.fx = wh.fy = 0;
	}
	/** After each physics substep: G-force measurement (50 ms window = typical structural crush time). */
	postStep(dt) {
		const v = this.body.getLinearVelocity().clone();
		this.velHist.push(v);
		const win = Math.round(.05 / dt);
		if (this.velHist.length > win + 1) this.velHist.shift();
		if (this.velHist.length > win) {
			const a = v.subtract(this.velHist[0]).scale(1 / (win * dt));
			a.y += 9.81;
			this.gNow = a.length() / 9.81;
			const M = this.vis.root.getWorldMatrix();
			const fwd = Vector3.TransformNormal(Vector3.Forward(), M).normalize();
			const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
			this.gLong = Vector3.Dot(a, fwd) / 9.81;
			this.gLat = Vector3.Dot(a, right) / 9.81;
		}
	}
	onCollision(e) {
		const imp = e.impulse || 0;
		if (!e.point || imp < 600) return;
		const other = e.collidedAgainst;
		const otherCar = other?.transformNode?.metadata?.carIdx;
		if (otherCar !== void 0 && this.onCarHit) this.onCarHit(otherCar, imp);
		const isGround = other && other.transformNode && other.transformNode.name === "groundCol";
		const inv = this.vis.root.computeWorldMatrix(true).clone().invert();
		const lp = Vector3.TransformCoordinates(e.point, inv);
		const dv = imp / MASS;
		if (this.onImpact && dv > 1.5 && this.time - this.lastImpactT > .05) {
			this.lastImpactT = this.time;
			this.onImpact({
				speed: this.speed,
				g: this.gNow,
				point: e.point.clone(),
				ground: !!isGround,
				dv,
				otherName: other?.transformNode?.name ?? ""
			});
		}
		if (!this.damage) return;
		const candidates = [];
		const near = (key) => {
			const s = this.shapes.find((x) => x.key === key);
			const d = lp.subtract(s.pos);
			const e2 = s.ext.scale(.5);
			const dx = Math.max(0, Math.abs(d.x) - e2.x), dy = Math.max(0, Math.abs(d.y) - e2.y), dz = Math.max(0, Math.abs(d.z) - e2.z);
			return Math.hypot(dx, dy, dz);
		};
		const thr = {
			frontWing: 2,
			nose: 4.5,
			rearWing: 4,
			wFR: 4,
			wFL: 4,
			wRR: 4.8,
			wRL: 4.8
		};
		const otherName = other?.transformNode?.name ?? "";
		const tough = otherName === "barrierCol" || otherName === "tyreCol" ? Math.min(1, this.toughness) : this.toughness;
		for (const key of Object.keys(thr)) {
			if (this.detached.has(key)) continue;
			const d = near(key);
			if (d < .35 && dv * (isGround ? .6 : 1) > thr[key] * tough) candidates.push([key, d]);
		}
		if (dv > 8 * tough) {
			for (const key of Object.keys(thr)) if (!this.detached.has(key) && Math.random() < Math.min(.6, (dv - 6 * tough) * .06)) candidates.push([key, 1]);
		}
		for (const [key] of candidates) this.detach(key, e.normal ?? Vector3.Up(), dv);
		const hitDv = isGround ? dv > 6 ? (dv - 6) * .5 : 0 : dv;
		if (hitDv > .3) {
			this.hitAcc += hitDv / tough;
			const over = Math.max(0, this.hitAcc - BODY_HIT_FREE), was = Math.max(0, this.hitPeak - BODY_HIT_FREE);
			if (over > was) {
				const inc = over - was;
				this.hitPeak = this.hitAcc;
				const before = this.bodyDamage;
				this.bodyDamage = Math.min(1, this.bodyDamage + inc * BODY_PER_DV);
				for (const step of [
					.3,
					.6,
					.9
				]) if (before < step && this.bodyDamage >= step) this.onBodyDamage?.(step);
				if (this.dents) {
					const z = Math.max(-2.6, Math.min(2.9, lp.z));
					const half = z > 1 ? .22 : z > -1.45 ? z > .5 ? .42 : .76 : .34;
					const c = new Vector3(Math.max(-half, Math.min(half, lp.x)), Math.max(.15, Math.min(.85, lp.y)), z);
					const inLocal = new Vector3(-c.x, .45 - c.y, -c.z * .25);
					if (inLocal.lengthSquared() < 1e-4) inLocal.set(0, -1, 0);
					const M = this.vis.root.getWorldMatrix();
					const inward = Vector3.TransformNormal(inLocal.normalize(), M).normalize();
					this.dents.dent(Vector3.TransformCoordinates(c, M), inward, Math.min(.12, inc * .03), .45 + Math.min(.4, this.hitAcc * .025));
				}
			}
		}
	}
	detach(key, normal, dv) {
		if (this.detached.has(key)) return;
		if (key === "frontWing" && this.detached.has("nose")) return;
		this.detached.add(key);
		if (key === "nose") this.detached.add("frontWing");
		const vis = this.vis;
		let node;
		let shape;
		let mass;
		const wheelIdx = {
			wFR: 0,
			wFL: 1,
			wRR: 2,
			wRL: 3
		};
		if (key in wheelIdx) {
			const i = wheelIdx[key];
			const wv = vis.wheels[i];
			const wh = this.wheels[i];
			wh.attached = false;
			for (const a of wv.arms) a.setEnabled(false);
			node = wv.pivot;
			const h = wh.W / 2;
			shape = new PhysicsShapeCylinder(new Vector3(-h, 0, 0), new Vector3(h, 0, 0), wh.R, this.scene);
			mass = 14;
			shape.material = {
				friction: .9,
				restitution: .35
			};
		} else {
			node = key === "nose" ? vis.nose : key === "frontWing" ? vis.frontWing : vis.rearWing;
			const s = this.shapes.find((x) => x.key === key);
			let ext = s.ext.clone();
			let pos = s.pos.clone();
			if (key === "nose" && !this.vis.frontWing.parent) {} else if (key === "nose") {
				ext = new Vector3(1.95, .4, 2);
				pos = new Vector3(0, .3, 2.35);
			}
			mass = key === "nose" ? 16 : 8;
			shape = new PhysicsShapeBox(pos, Quaternion.Identity(), ext.scale(.9), this.scene);
			shape.material = {
				friction: .5,
				restitution: .2
			};
		}
		shape.filterMembershipMask = MASK.PARTS;
		shape.filterCollideMask = MASK.GROUND | MASK.WALL | MASK.PROPS | MASK.PARTS;
		this.vis.root.computeWorldMatrix(true);
		if (node.parent && node.parent !== this.vis.root) node.parent.computeWorldMatrix(true);
		node.computeWorldMatrix(true);
		const pointVel = this.pointVelocity(node.getAbsolutePosition());
		const carLV = this.body.getLinearVelocity();
		const spinPart = pointVel.subtract(carLV);
		if (spinPart.length() > 12) spinPart.normalize().scaleInPlace(12);
		pointVel.copyFrom(carLV.add(spinPart));
		node.setParent(null);
		if (!node.rotationQuaternion) node.rotationQuaternion = Quaternion.FromEulerVector(node.rotation);
		const b = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, this.scene);
		b.shape = shape;
		key in wheelIdx ? Vector3.Zero() : shape.getBoundingBox ? Vector3.Zero() : Vector3.Zero();
		b.setMassProperties({ mass });
		const kick = normal.scale(Math.min(8, dv * .35)).add(new Vector3((Math.random() - .5) * 3, 2 + Math.random() * 3, (Math.random() - .5) * 3));
		b.setLinearVelocity(pointVel.add(kick));
		b.setAngularVelocity(new Vector3((Math.random() - .5) * 25, (Math.random() - .5) * 25, (Math.random() - .5) * 25));
		b.setAngularDamping(.15);
		b.setLinearDamping(.02);
		this.looseBodies.push({
			body: b,
			node,
			key,
			t: this.time
		});
		if (key === "frontWing" || key === "nose") this.aeroF = .35;
		if (key === "rearWing") {
			this.aeroR = .55;
			this.dragMul = .8;
		}
		this.rebuildShape();
		this.onDetach?.(key, node);
	}
	pointVelocity(p) {
		const com = Vector3.TransformCoordinates(new Vector3(0, .3, -.15), this.vis.root.getWorldMatrix());
		return this.body.getLinearVelocity().add(Vector3.Cross(this.body.getAngularVelocity(), p.subtract(com)));
	}
	/** Update visual wheels (suspension travel, steering, spin). */
	syncVisuals() {
		this.vis.wheels.forEach((wv, i) => {
			const wh = this.wheels[i];
			if (!wh.attached) return;
			const len = Math.max(0, Math.min(L_REST, L_REST - wh.comp));
			wv.pivot.position.y = wh.hard.y - len;
			if (wh.front) wv.pivot.rotation.y = this.steer;
			wv.spin.rotation.x = wv.left ? -wh.angle : wh.angle;
		});
	}
	get partsLost() {
		return this.detached.size;
	}
};
// src/circuitData.ts
const REAL_CIRCUITS = [
	{
		id: "australia",
		name: "Australia",
		length: 5273,
		pts: [
			0,
			0,
			-89.3,
			88.2,
			-221.5,
			223.1,
			-229.2,
			230.8,
			-232.4,
			241.5,
			-231.9,
			246.2,
			-229.7,
			250.5,
			-225.2,
			261.4,
			-217.7,
			274.7,
			-213.1,
			291.6,
			-210.5,
			312.3,
			-209.9,
			327.6,
			-214.6,
			357.3,
			-220.4,
			372.4,
			-229.4,
			388.2,
			-240.1,
			400.9,
			-263.6,
			424.3,
			-291.5,
			449.9,
			-330.8,
			487.9,
			-378.8,
			539.1,
			-398,
			559.6,
			-449.1,
			623.8,
			-474.5,
			657.7,
			-500.7,
			699,
			-551.2,
			787.4,
			-563.7,
			812.2,
			-571.2,
			830.7,
			-570.3,
			841.1,
			-566,
			848.4,
			-555.3,
			853.8,
			-519.7,
			860,
			-452.3,
			873.8,
			-444.5,
			876.9,
			-439.5,
			880.1,
			-436.2,
			884.8,
			-431.3,
			899.3,
			-430.3,
			914.7,
			-434.9,
			1046.3,
			-436.5,
			1094.6,
			-435.3,
			1098.7,
			-421,
			1115.4,
			-407.9,
			1125.3,
			-307.7,
			1197.7,
			-285.4,
			1210.5,
			-181.9,
			1252.7,
			-142.9,
			1266.8,
			-107.5,
			1288.2,
			-80.6,
			1304.5,
			-68.6,
			1306.7,
			-59,
			1306.8,
			-50.1,
			1301.5,
			-38.5,
			1287.8,
			-24.3,
			1275.3,
			-5,
			1261.6,
			19.6,
			1252.4,
			51.5,
			1248.5,
			80.3,
			1247.2,
			104.7,
			1243.5,
			131.9,
			1234,
			155.9,
			1222.6,
			182.5,
			1202.9,
			200.4,
			1186.9,
			218.2,
			1163.7,
			234.9,
			1134.7,
			244.3,
			1105.3,
			250.1,
			1082.5,
			253.1,
			1063.4,
			277.4,
			930.9,
			277.5,
			914.4,
			274.9,
			894.5,
			268.4,
			874.1,
			260.8,
			856.8,
			247.2,
			837.4,
			234.6,
			822.1,
			220.8,
			803.4,
			213.9,
			789.8,
			207.8,
			774.5,
			203.3,
			757,
			175.8,
			611.2,
			173.7,
			593.4,
			172.5,
			572.3,
			172.5,
			553,
			174.2,
			517.8,
			178.2,
			490.6,
			185.7,
			459.3,
			194.9,
			429.1,
			206.9,
			403.1,
			219.3,
			379,
			240.1,
			346.5,
			253.9,
			326,
			281.7,
			296.6,
			373.4,
			214.9,
			387.9,
			203.7,
			401.5,
			196.3,
			411.5,
			191.5,
			430.9,
			185.6,
			449.5,
			184,
			472.2,
			184.9,
			492.7,
			185,
			512.5,
			185.8,
			529.4,
			185.3,
			543.8,
			181.7,
			558.2,
			174.7,
			568,
			169.1,
			585.5,
			153.6,
			686.9,
			67.2,
			724.6,
			35.6,
			743.1,
			13.5,
			756.8,
			-2.4,
			771.7,
			-26.1,
			786.8,
			-61.3,
			801.9,
			-105.3,
			841.9,
			-243.9,
			865.9,
			-331.9,
			870.5,
			-356.4,
			873,
			-368.7,
			873.3,
			-376.3,
			867,
			-379.6,
			848.2,
			-386.8,
			757.9,
			-423.3,
			664.9,
			-460.3,
			657.7,
			-462.3,
			646.1,
			-463.6,
			632,
			-462.6,
			617.4,
			-456.6,
			602.7,
			-446.7,
			594,
			-438.7,
			585.6,
			-425.7,
			530.5,
			-323.9,
			497.1,
			-269.9,
			492.7,
			-262.6,
			488,
			-258.4,
			483.4,
			-256.6,
			475.4,
			-256.3,
			469.7,
			-259.5,
			409.9,
			-327.4,
			401.5,
			-335.7,
			392.6,
			-340.9,
			381.3,
			-345.4,
			371.3,
			-347.7,
			362.4,
			-347.6,
			351.6,
			-345.5,
			336.8,
			-340.3,
			325.8,
			-332.5,
			321.5,
			-328.2
		]
	},
	{
		id: "china",
		name: "China",
		length: 5448,
		pts: [
			0,
			0,
			-92.2,
			-23.1,
			-109,
			-24.7,
			-129.3,
			-24.7,
			-147.3,
			-18.9,
			-159.7,
			-13.7,
			-176,
			-3.2,
			-187.8,
			7.3,
			-196.8,
			19.3,
			-203.5,
			33.5,
			-209.1,
			47.7,
			-209.7,
			62.8,
			-209.1,
			80.2,
			-206.9,
			93.3,
			-203,
			105.9,
			-195.6,
			116.9,
			-185.5,
			126.3,
			-163,
			136.2,
			-142.2,
			136.2,
			-125.9,
			130,
			-119.2,
			122.6,
			-114.6,
			114.8,
			-114.2,
			103.7,
			-117.5,
			88.1,
			-124.2,
			64.5,
			-125.9,
			54.5,
			-121.9,
			44.5,
			-112.4,
			34,
			-96.1,
			27.8,
			-78.2,
			31.5,
			-68.6,
			37.7,
			-62.4,
			48.1,
			-56.8,
			58.7,
			-51.2,
			72.8,
			-47.8,
			88.5,
			-46.6,
			106.4,
			-49.5,
			121.5,
			-58.5,
			138.3,
			-64.7,
			148.8,
			-83.2,
			171.4,
			-132.7,
			224.3,
			-170.9,
			274.1,
			-202.4,
			308.1,
			-241.7,
			352.7,
			-254.1,
			373.7,
			-259.8,
			388.8,
			-300.2,
			507.8,
			-313.1,
			543.5,
			-324.3,
			578.7,
			-324.9,
			587.6,
			-319.9,
			594.9,
			-309.7,
			599.1,
			-292.3,
			595.9,
			-274.3,
			583.9,
			-259.2,
			571.3,
			-244,
			555.1,
			-222.6,
			533.1,
			-204.1,
			505.8,
			-171.4,
			448.7,
			-127.6,
			371.6,
			-113.6,
			350.2,
			-99.5,
			333.4,
			-83.8,
			318.1,
			-65.2,
			308.1,
			-45.5,
			300.8,
			-25.3,
			296.7,
			-1.7,
			296.7,
			19.1,
			300.8,
			39.3,
			308.1,
			59.5,
			320.8,
			78.7,
			336.5,
			93.8,
			354.3,
			110.2,
			389.4,
			135.4,
			442.9,
			146.2,
			459.1,
			157.4,
			470.1,
			171.4,
			478.5,
			192.2,
			487.5,
			211.9,
			489,
			228.8,
			487.5,
			244,
			481.7,
			257.5,
			472.8,
			267,
			464.9,
			275.4,
			455.5,
			317,
			374.7,
			327.2,
			363.7,
			339.5,
			360,
			351.3,
			362.2,
			362,
			366.4,
			403.6,
			421.4,
			409.2,
			432.4,
			409.2,
			442.3,
			405.8,
			452.3,
			304.1,
			625.2,
			240.6,
			728,
			170.9,
			843.3,
			161.4,
			846.4,
			151.8,
			843.9,
			142.7,
			836,
			132.1,
			824,
			121.9,
			811.4,
			112.4,
			805.1,
			100.6,
			801.4,
			88.2,
			803.5,
			75.9,
			814.5,
			61.3,
			830.7,
			53.9,
			843.9,
			49.5,
			855.9,
			47.2,
			873.8,
			48.3,
			890,
			51.2,
			905.7,
			56.2,
			920.4,
			69.7,
			938.2,
			82.6,
			948.2,
			100.6,
			956.1,
			119.8,
			960.2,
			135,
			961.7,
			153.5,
			960.7,
			177.6,
			954.9,
			193.4,
			948.2,
			209.7,
			939.3,
			232.1,
			918.2,
			251.9,
			890.5,
			465.5,
			563.4,
			598.7,
			362.2,
			667.9,
			257.3,
			728.5,
			162.5,
			808.9,
			42.5,
			894.9,
			-83.4,
			900,
			-94.4,
			899.4,
			-104.9,
			892.1,
			-112.2,
			880.3,
			-111.2,
			856.1,
			-99.6,
			842,
			-89.6,
			826.4,
			-78.2,
			661.7,
			146.8,
			654.4,
			150.9,
			640.9,
			152,
			434.5,
			103.2
		]
	},
	{
		id: "bahrain",
		name: "Bahrain",
		length: 5418,
		pts: [
			0,
			0,
			9.4,
			337,
			18.3,
			557.8,
			22.5,
			567.7,
			31.3,
			569.2,
			40.8,
			566.7,
			47.9,
			561.4,
			93.4,
			515.3,
			105.8,
			510.6,
			119.4,
			511.6,
			198.6,
			537.3,
			217.6,
			539.4,
			234.8,
			538.3,
			754.6,
			437.7,
			772.3,
			432.4,
			781.8,
			422.5,
			784.1,
			409.9,
			782.3,
			397.9,
			776.4,
			384.3,
			765.2,
			370.6,
			752.3,
			359.6,
			734.5,
			345.9,
			671.8,
			299.3,
			621.5,
			247,
			609.1,
			234.8,
			599.1,
			217.6,
			576.6,
			166.7,
			568.9,
			155.7,
			557,
			147.9,
			545.2,
			141.6,
			526.3,
			139.4,
			469.5,
			148.9,
			454.1,
			148.3,
			438.2,
			145.2,
			425.1,
			138.4,
			409.2,
			123.8,
			293.8,
			-22.5,
			282.7,
			-32.5,
			266.7,
			-35,
			256.7,
			-27.2,
			253.1,
			-11.5,
			253.7,
			12.6,
			281.5,
			178.2,
			297.4,
			282,
			299.8,
			302.5,
			296.8,
			321.4,
			292.7,
			335.5,
			284.5,
			349.6,
			237.1,
			390.5,
			230.6,
			393.6,
			223.5,
			391.6,
			219.4,
			384.3,
			202.2,
			256.3,
			197.5,
			170.9,
			189.2,
			17.3,
			183.3,
			-143.1,
			177.3,
			-289.3,
			179.7,
			-313.3,
			189.2,
			-327.6,
			204,
			-335.4,
			224.7,
			-339.6,
			246,
			-338,
			272.6,
			-332.8,
			299.8,
			-319.7,
			322.8,
			-303.5,
			345.3,
			-280.4,
			359,
			-257.9,
			384.4,
			-191.8,
			398.6,
			-164,
			412.1,
			-147.8,
			429.9,
			-133.1,
			451.2,
			-120,
			480.8,
			-112.6,
			513.3,
			-112.1,
			536.3,
			-117.4,
			567.1,
			-132.1,
			648.1,
			-172.4,
			664.7,
			-184.5,
			678.9,
			-198.6,
			686,
			-211.7,
			694.8,
			-226.4,
			694.8,
			-239.5,
			687.7,
			-253.1,
			673.5,
			-266.8,
			654,
			-281.4,
			40.2,
			-625.2,
			29,
			-631,
			11.2,
			-631.6,
			3.5,
			-624.2,
			-23.7,
			-566.5,
			-26.1,
			-543.5,
			-25.5,
			-500,
			-17.8,
			-261.5
		]
	},
	{
		id: "saudi",
		name: "Saudi Arabia",
		length: 6196,
		pts: [
			0,
			0,
			-140.7,
			411.2,
			-148.7,
			418.2,
			-155.7,
			419.1,
			-187.8,
			408.6,
			-196.5,
			410.8,
			-204.2,
			414.6,
			-210.2,
			422.8,
			-213.6,
			434.1,
			-207.9,
			465.9,
			-184.2,
			539.9,
			-181.7,
			550.6,
			-181.2,
			572,
			-190.5,
			630.5,
			-222,
			815.1,
			-224.7,
			852.5,
			-231.3,
			864.9,
			-264,
			877.8,
			-279.4,
			887.4,
			-291.5,
			897.9,
			-307.9,
			924,
			-316.7,
			950.2,
			-318.2,
			982,
			-313.7,
			1006.6,
			-306.8,
			1021,
			-284.3,
			1055.2,
			-276.1,
			1073.9,
			-272.3,
			1093.4,
			-274.6,
			1123.1,
			-286.3,
			1173.2,
			-300.5,
			1195.5,
			-309.5,
			1203,
			-331.1,
			1218,
			-341.9,
			1226.1,
			-350,
			1235.2,
			-356,
			1257.9,
			-354.2,
			1354.4,
			-350.9,
			1375.4,
			-330.1,
			1402.1,
			-313.7,
			1413.5,
			-274.9,
			1427.3,
			-263.8,
			1433.3,
			-250.3,
			1454.9,
			-243.1,
			1497.6,
			-236.5,
			1531.5,
			-221.5,
			1579.9,
			-210.3,
			1609.9,
			-202.3,
			1659.7,
			-199.6,
			1693.4,
			-201,
			1731.3,
			-206.1,
			1880.9,
			-217.5,
			2074.1,
			-221.9,
			2086.6,
			-233.1,
			2102.3,
			-247.4,
			2112,
			-269.3,
			2119.7,
			-291.3,
			2116.3,
			-305.9,
			2108.7,
			-320.7,
			2098.6,
			-333,
			2075.3,
			-339.1,
			2043.4,
			-337.7,
			2014.7,
			-332,
			1991.6,
			-299,
			1933.9,
			-281.4,
			1906.7,
			-266.7,
			1867,
			-261,
			1841.9,
			-256.9,
			1806.9,
			-258,
			1779.8,
			-261.3,
			1748.2,
			-272.3,
			1715.1,
			-285,
			1686.9,
			-302.3,
			1653.2,
			-316.5,
			1620.9,
			-322.7,
			1585.4,
			-322.3,
			1561.2,
			-322.3,
			1542.5,
			-329,
			1528.4,
			-339.1,
			1516.3,
			-355.1,
			1507.2,
			-389.4,
			1497.1,
			-413.6,
			1476.7,
			-424.8,
			1458.2,
			-429,
			1442.5,
			-434.5,
			1411.3,
			-436,
			1375.6,
			-436,
			1351.4,
			-433.7,
			1324.2,
			-429.4,
			1295.3,
			-417.4,
			1259.2,
			-386.4,
			1192.6,
			-365.4,
			1141.5,
			-354.4,
			1098.2,
			-349.7,
			1059.5,
			-351.2,
			1022.2,
			-353.4,
			999.4,
			-353,
			950.5,
			-350.2,
			936.6,
			-347,
			914.1,
			-333.8,
			873.9,
			-321.9,
			848.4,
			-305.8,
			821.2,
			-279.5,
			779.4,
			-261.8,
			747.7,
			-248.5,
			714,
			-234.5,
			663.2,
			-230.1,
			625.6,
			-227.9,
			583.3,
			-229.1,
			544.6,
			-233.5,
			509.4,
			-241.8,
			462.3,
			-246.8,
			446,
			-251.5,
			431.1,
			-250.5,
			417.6,
			-246.6,
			404,
			-236.4,
			389,
			-225.3,
			379.1,
			-199.2,
			357.7,
			-186.3,
			341.8,
			-174.3,
			319.9,
			-156.8,
			239.4,
			-156.6,
			218.6,
			-164.5,
			194.6,
			-181.4,
			162.8,
			-237.3,
			53.5,
			-250.9,
			19.8,
			-261.7,
			-19.2,
			-265.7,
			-46.8,
			-267.4,
			-71.7,
			-262.5,
			-128.8,
			-248,
			-185.5,
			-238.5,
			-220.1,
			-228.8,
			-253.3,
			-216.3,
			-294.6,
			-197.1,
			-338.4,
			-168.9,
			-390.2,
			-148.9,
			-418.5,
			-123.9,
			-451.2,
			-88.9,
			-491.6,
			-43.5,
			-532,
			-.9,
			-560.6,
			88.2,
			-622.9,
			112.8,
			-633.1,
			129.1,
			-628.6,
			143.5,
			-619.5,
			152.6,
			-603.7,
			151.7,
			-587,
			128.4,
			-482.8,
			83.6,
			-267.5,
			60.4,
			-185,
			38.8,
			-116.9
		]
	},
	{
		id: "monaco",
		name: "Monaco",
		length: 3324,
		pts: [
			0,
			0,
			-1.6,
			10,
			.6,
			19,
			6.4,
			31.4,
			11.9,
			40,
			28.9,
			61.6,
			115.4,
			179.1,
			121.5,
			187.6,
			130.4,
			190.1,
			141.2,
			187,
			148.8,
			180.8,
			154.2,
			171,
			155.4,
			160,
			155.6,
			150.9,
			156.5,
			143.4,
			161,
			134.5,
			166.2,
			127.8,
			175.9,
			114.1,
			182.5,
			102,
			185.1,
			94.6,
			188.4,
			90.3,
			193.6,
			88.8,
			199.6,
			90.6,
			204.1,
			95.3,
			205.5,
			102,
			202.5,
			107.6,
			194.9,
			113.2,
			172.3,
			141.9,
			169.1,
			148.8,
			169,
			155.5,
			170.8,
			160.6,
			173.2,
			165.3,
			183.8,
			170.8,
			200.2,
			175,
			209.1,
			178.4,
			218.3,
			182,
			231,
			186.5,
			244.8,
			187.5,
			252.1,
			183.8,
			254.8,
			172.5,
			252.3,
			106.2,
			242.1,
			38,
			231.5,
			-5.3,
			219.6,
			-36.2,
			199.4,
			-71.6,
			176.1,
			-101.5,
			142.4,
			-138.3,
			94.1,
			-167.9,
			65.3,
			-182,
			9.9,
			-207.9,
			-27.4,
			-220.8,
			-82.4,
			-233.8,
			-117.9,
			-239.4,
			-136.7,
			-243,
			-139.9,
			-248.4,
			-140.1,
			-253.2,
			-141.2,
			-258.8,
			-143.6,
			-264.2,
			-151.6,
			-267,
			-162.8,
			-268.9,
			-175.3,
			-261.8,
			-182.1,
			-261.3,
			-281.3,
			-274.3,
			-330.5,
			-281.4,
			-375.8,
			-288.6,
			-388.4,
			-290.4,
			-396.7,
			-291.9,
			-402.7,
			-298.1,
			-412.2,
			-316.8,
			-420.2,
			-334.9,
			-426.7,
			-353,
			-429.5,
			-365.9,
			-432.5,
			-388.4,
			-432.7,
			-426.9,
			-432.3,
			-436.4,
			-429.5,
			-443,
			-423.9,
			-449.3,
			-411.4,
			-458.5,
			-403.1,
			-466.1,
			-399.4,
			-474.4,
			-398,
			-486.3,
			-383.9,
			-568.1,
			-380.2,
			-582.4,
			-379.1,
			-587,
			-379.4,
			-593.1,
			-383,
			-598,
			-391,
			-603.6,
			-399,
			-607.5,
			-400.8,
			-613,
			-399.3,
			-624.7,
			-390.2,
			-651.3,
			-381.9,
			-671.3,
			-373.5,
			-687.1,
			-359,
			-707.8,
			-340.9,
			-726.1,
			-327.5,
			-733.8,
			-312.6,
			-740.8,
			-305.1,
			-744.1,
			-301.3,
			-748.3,
			-297,
			-761.4,
			-299.1,
			-768.2,
			-305.8,
			-772.2,
			-335.8,
			-780.1,
			-352.5,
			-782.8,
			-363.5,
			-783,
			-373.3,
			-781.6,
			-379.5,
			-776.9,
			-383.3,
			-773,
			-383.5,
			-763.9,
			-384.9,
			-756.6,
			-387.8,
			-747.6,
			-404.7,
			-726.8,
			-417,
			-706.9,
			-426.7,
			-692,
			-436.9,
			-663.7,
			-459.5,
			-585.1,
			-465.6,
			-559.8,
			-470,
			-532.6,
			-475.6,
			-493,
			-480,
			-441.6,
			-480,
			-408,
			-478.6,
			-382.3,
			-475.8,
			-355.6,
			-470.8,
			-337,
			-465.2,
			-320.4,
			-462.4,
			-310.1,
			-461.1,
			-301.1,
			-461.7,
			-287.4,
			-461.9,
			-279,
			-459.2,
			-274,
			-452.2,
			-270.6,
			-435.2,
			-266.5,
			-420,
			-265.9,
			-399.2,
			-263.3,
			-370.2,
			-259.6,
			-344.5,
			-255.1,
			-279.1,
			-235.8,
			-242.5,
			-225.8,
			-209,
			-220.4,
			-186.1,
			-218.5,
			-168.1,
			-212,
			-116.3,
			-187.5,
			-93.6,
			-178.1,
			-60.4,
			-170.7,
			-32.7,
			-166.8,
			-6.3,
			-162.3,
			8.6,
			-157.1,
			26.7,
			-145.8,
			42.3,
			-129.4,
			51.2,
			-115.6,
			55.1,
			-101.2,
			54.5,
			-86.1,
			51.9,
			-71.8,
			46.3,
			-56.2,
			38.8,
			-41.3,
			27.1,
			-32.1,
			15.8,
			-21.6,
			10.4,
			-16.8,
			5.3,
			-11.7
		]
	},
	{
		id: "spain",
		name: "Spain",
		length: 4664,
		pts: [
			0,
			0,
			-124.3,
			-197.4,
			-193,
			-308,
			-264.5,
			-420.9,
			-339.2,
			-541.1,
			-364.8,
			-581.7,
			-372.9,
			-590.8,
			-380.3,
			-597.2,
			-386.6,
			-600.1,
			-397.9,
			-601.6,
			-408.2,
			-600.9,
			-415.9,
			-598.9,
			-423.3,
			-594.9,
			-449.1,
			-578.4,
			-457.2,
			-574.8,
			-471.9,
			-571.5,
			-483.7,
			-571.5,
			-500.6,
			-575.2,
			-510.1,
			-581.2,
			-581.7,
			-634.7,
			-591.6,
			-639.7,
			-602,
			-643.5,
			-615.8,
			-648.2,
			-628.8,
			-650.2,
			-640.2,
			-650.2,
			-652.6,
			-649.5,
			-666.4,
			-647.7,
			-679.8,
			-643.4,
			-696,
			-635.4,
			-704.3,
			-629.3,
			-711.9,
			-622.6,
			-718.8,
			-616.4,
			-737.1,
			-592.3,
			-746.1,
			-573.8,
			-752.6,
			-553.1,
			-754.3,
			-538.5,
			-755.9,
			-521.2,
			-755.5,
			-502.8,
			-752.8,
			-483.4,
			-745.1,
			-452.5,
			-736.6,
			-427.5,
			-727.4,
			-408,
			-717.6,
			-392.5,
			-593.3,
			-194.8,
			-585.8,
			-187.8,
			-575.4,
			-181.7,
			-556,
			-176.9,
			-543.7,
			-178.4,
			-533.7,
			-181.4,
			-522.3,
			-187.8,
			-509.3,
			-198.3,
			-501,
			-207.7,
			-491,
			-227.7,
			-487.4,
			-242.9,
			-486.4,
			-266.3,
			-487.2,
			-280.3,
			-490.7,
			-296.1,
			-497.5,
			-311.6,
			-510,
			-335.5,
			-600.2,
			-476.6,
			-602.7,
			-486.1,
			-602.9,
			-494.5,
			-600.6,
			-504.5,
			-596.5,
			-511.4,
			-591.9,
			-517.2,
			-584.7,
			-522.2,
			-575.8,
			-525.3,
			-568.9,
			-526.5,
			-557.5,
			-524.3,
			-552.2,
			-522.2,
			-416.5,
			-460.8,
			-397.7,
			-449.1,
			-379,
			-434.8,
			-360.2,
			-417,
			-346.9,
			-400.9,
			-292.9,
			-316.1,
			-287.1,
			-303.5,
			-284.6,
			-294.7,
			-286.8,
			-280.8,
			-293.7,
			-268.3,
			-304.4,
			-258.4,
			-329,
			-243.9,
			-342.4,
			-233,
			-349.8,
			-224.6,
			-357.1,
			-213.9,
			-361.2,
			-206.7,
			-395.2,
			-125.8,
			-433.7,
			-34.6,
			-436.7,
			-18.9,
			-436.7,
			-2.9,
			-435.2,
			9.5,
			-432.7,
			21.3,
			-425.1,
			35.1,
			-419.3,
			44.5,
			-406.8,
			58.2,
			-394.4,
			67.8,
			37.4,
			289.3,
			52.5,
			297.9,
			60.4,
			306.3,
			64.2,
			314.5,
			65.2,
			324.2,
			62.1,
			335.1,
			57.1,
			343.8,
			49.7,
			350.9,
			39.1,
			359,
			21.9,
			366.6,
			11.2,
			369.2,
			-3.5,
			371.2,
			-16.1,
			371.7,
			-28.9,
			370.9,
			-42.8,
			367.4,
			-62.1,
			358,
			-75.3,
			350.4,
			-93.8,
			334.1,
			-112.1,
			321,
			-124.7,
			315.3,
			-144.3,
			313.9,
			-155.9,
			316.5,
			-169.8,
			323.6,
			-180.9,
			332.9,
			-187.8,
			343.8,
			-193.4,
			356,
			-195.2,
			369.5,
			-195.7,
			375.8,
			-191.8,
			393.6,
			-185,
			406.3,
			-174.4,
			416.6,
			-71.5,
			501.4,
			-61.3,
			509.9,
			-48.5,
			517.5,
			-36.9,
			521.6,
			-20.6,
			524.2,
			-4.7,
			524.6,
			10,
			521.6,
			22,
			516.5,
			46.3,
			501,
			73.4,
			483.6,
			96.8,
			467.4,
			112,
			458.6,
			163.1,
			426.1,
			175.4,
			417.4,
			183.3,
			409.2,
			190.3,
			399.6,
			196.1,
			388.6,
			200.8,
			373.9,
			203.5,
			360.3,
			203.6,
			340.6,
			200.8,
			322.9,
			186.6,
			294.8
		]
	},
	{
		id: "canada",
		name: "Canada",
		length: 4365,
		pts: [
			0,
			0,
			23.5,
			-109.5,
			41.1,
			-190.3,
			50.8,
			-250,
			52.1,
			-299.2,
			36.9,
			-431.3,
			39.7,
			-447.1,
			50.3,
			-457,
			89.5,
			-474.4,
			97.3,
			-480.1,
			101.1,
			-491.6,
			99.7,
			-503.2,
			94.1,
			-514.7,
			83.5,
			-523.6,
			70.1,
			-528.8,
			52.6,
			-528.8,
			33.3,
			-524.6,
			-12.9,
			-511.6,
			-44.3,
			-501,
			-74.2,
			-484.8,
			-102.8,
			-465.9,
			-168.8,
			-409.3,
			-208,
			-372.6,
			-215.4,
			-361.2,
			-217.2,
			-351.7,
			-216.7,
			-342.3,
			-209.9,
			-321.2,
			-207.5,
			-308.2,
			-208.9,
			-297.7,
			-213.5,
			-288.8,
			-288.7,
			-197,
			-302.1,
			-185.6,
			-327.5,
			-167.7,
			-342.7,
			-155.1,
			-359.3,
			-133.1,
			-368.6,
			-109.5,
			-375,
			-85.4,
			-377.3,
			-66,
			-376.8,
			77.1,
			-376.8,
			89.1,
			-381.9,
			98.5,
			-391.2,
			105.9,
			-407.3,
			109.5,
			-429,
			104.3,
			-441.4,
			102.7,
			-456.6,
			107,
			-469.6,
			115.3,
			-478.8,
			124.2,
			-487.1,
			135.2,
			-492.2,
			145.2,
			-499.1,
			165.1,
			-505.1,
			189.7,
			-512,
			220.2,
			-512.9,
			245.9,
			-521.7,
			355.4,
			-520.8,
			414.6,
			-519.4,
			462.3,
			-515.2,
			514.7,
			-509.7,
			556.1,
			-504.2,
			588.7,
			-465.4,
			744.8,
			-459,
			759,
			-449.7,
			764.7,
			-440,
			766.8,
			-425.8,
			767.9,
			-414.7,
			771.6,
			-404,
			777.8,
			-392.5,
			789.9,
			-383.8,
			804.1,
			-375.9,
			823.4,
			-337.6,
			979.1,
			-322.4,
			1063.5,
			-317.4,
			1122.7,
			-315,
			1183.6,
			-315.5,
			1203.5,
			-317.8,
			1224.4,
			-346,
			1362.8,
			-346.9,
			1371.1,
			-346,
			1378.5,
			-339.5,
			1385.8,
			-327,
			1387.9,
			-319.1,
			1385.3,
			-313.6,
			1379,
			-311.8,
			1373.8,
			-308.5,
			1342.9,
			-303.9,
			1295.6,
			-302.1,
			1280,
			-296.1,
			1262.6,
			-275.8,
			1221.3,
			-257.8,
			1184.6,
			-166.9,
			949.7,
			-156.3,
			919.4,
			-21.7,
			274.7,
			-16.1,
			248,
			-17.5,
			239.1,
			-23.5,
			232.2,
			-34.1,
			228.1,
			-41,
			221.2,
			-43.8,
			213.4,
			-43.3,
			203.4,
			-18.9,
			91.7
		]
	},
	{
		id: "austria",
		name: "Austria",
		length: 4302,
		pts: [
			0,
			0,
			-86.2,
			-22.9,
			-299.9,
			-81.1,
			-314.6,
			-82.2,
			-324.4,
			-73.3,
			-341,
			-41.3,
			-393.3,
			29.5,
			-450.1,
			110.2,
			-494.7,
			181.5,
			-535.5,
			251.7,
			-602.1,
			397,
			-620.4,
			435.7,
			-648.6,
			481.3,
			-691.9,
			534.3,
			-763.9,
			606.6,
			-830.5,
			673.2,
			-834.5,
			682.1,
			-834.1,
			691.5,
			-826.4,
			696.2,
			-809,
			699.3,
			-754.5,
			705.6,
			-699.9,
			707.8,
			-643.6,
			707.2,
			-590,
			702,
			-527.8,
			692,
			-337.9,
			655.3,
			-251.2,
			643.8,
			-63.9,
			635.9,
			-48.6,
			630.7,
			-39.3,
			620.2,
			-35.7,
			608.7,
			-36.6,
			596.6,
			-41.5,
			585.1,
			-60.3,
			558.3,
			-75.1,
			540.5,
			-102.3,
			516.4,
			-132.2,
			500.2,
			-168.5,
			488.1,
			-207.8,
			481.8,
			-248.9,
			484.5,
			-408.5,
			510.2,
			-429.9,
			507.5,
			-447.4,
			501.3,
			-462.6,
			490.7,
			-476,
			476.6,
			-484.5,
			459.8,
			-489,
			441.4,
			-489.8,
			424.7,
			-487.2,
			406.3,
			-482.3,
			392.7,
			-404.9,
			257.5,
			-392,
			243.3,
			-371.4,
			230.3,
			-347.7,
			224.9,
			-324.9,
			227.1,
			-300.8,
			237.1,
			-286,
			249.1,
			-270.8,
			268,
			-256.5,
			286.3,
			-241.3,
			302,
			-223,
			314.6,
			-201.6,
			327.2,
			-171.6,
			338.3,
			-140.3,
			345,
			107.3,
			350.3,
			297.8,
			354.9,
			317.9,
			354.5,
			337.5,
			347.6,
			353.7,
			335.6,
			366.6,
			319.4,
			376.4,
			297.9,
			415.3,
			166.8,
			417.6,
			154.8,
			415.3,
			145.9,
			410.8,
			139,
			395.7,
			127,
			375.6,
			115,
			349.6,
			101.9,
			320.1,
			89.3,
			285.2,
			77.7
		]
	},
	{
		id: "britain",
		name: "Great Britain",
		length: 5877,
		pts: [
			0,
			0,
			186.5,
			16.2,
			219.6,
			14.2,
			245.1,
			5.8,
			261.7,
			-5.2,
			281.6,
			-28.2,
			294.1,
			-54.5,
			304.2,
			-87.5,
			318.4,
			-143.6,
			332.9,
			-198.6,
			341.4,
			-259.4,
			345,
			-297.7,
			349.9,
			-390.4,
			351.9,
			-469.6,
			355.2,
			-500.5,
			366.9,
			-529.4,
			389.1,
			-569.8,
			398.5,
			-592.8,
			398.1,
			-610.1,
			394,
			-630.5,
			362.5,
			-713.9,
			360.4,
			-747.5,
			365.3,
			-771.5,
			376.6,
			-791.9,
			407.8,
			-835.4,
			415,
			-855.4,
			415.8,
			-879,
			410.6,
			-900.5,
			391.6,
			-924,
			367.3,
			-941.4,
			334.1,
			-960.7,
			308.3,
			-976,
			290,
			-993.8,
			269,
			-1028.9,
			227.8,
			-1106.4,
			.8,
			-1524.2,
			-73.6,
			-1640,
			-94.6,
			-1668.4,
			-111.6,
			-1683.5,
			-131.4,
			-1693.5,
			-152.1,
			-1698.7,
			-171,
			-1697.2,
			-192.1,
			-1692.4,
			-209.9,
			-1684.6,
			-225.7,
			-1672,
			-239,
			-1652,
			-243.1,
			-1644.2,
			-263.3,
			-1600.2,
			-285.9,
			-1560.8,
			-310.2,
			-1528.4,
			-326.8,
			-1508.5,
			-345.4,
			-1488,
			-378.2,
			-1454.4,
			-451.4,
			-1366.9,
			-458.7,
			-1362.3,
			-468.8,
			-1361.1,
			-478.8,
			-1365.9,
			-509.6,
			-1393.7,
			-520.1,
			-1397.4,
			-530.6,
			-1396.3,
			-539.5,
			-1392.6,
			-552.1,
			-1380.6,
			-565.4,
			-1366.9,
			-582,
			-1344.9,
			-594.1,
			-1321.3,
			-602.7,
			-1297.2,
			-609.9,
			-1270,
			-610.7,
			-1259,
			-608.7,
			-1247.9,
			-602.7,
			-1237.5,
			-588.1,
			-1214.4,
			-364.8,
			-923,
			-314.6,
			-858.5,
			-304.2,
			-846.4,
			-285.9,
			-834.4,
			-264.1,
			-829.2,
			-246.3,
			-828.6,
			-221.6,
			-830.7,
			-152.9,
			-841.2,
			-130.2,
			-843.9,
			-106.7,
			-844.9,
			-80,
			-841.2,
			-55.8,
			-835,
			-34,
			-822.8,
			108.5,
			-709.6,
			117.7,
			-703.4,
			129.1,
			-697.6,
			140.8,
			-696.5,
			149.7,
			-699.8,
			157.8,
			-707.1,
			162.6,
			-715.4,
			186.9,
			-800.4,
			194.2,
			-812.4,
			204.3,
			-819.7,
			216,
			-820.3,
			229,
			-814.5,
			237.1,
			-804.1,
			242.3,
			-793,
			252.4,
			-765.2,
			260.5,
			-741.7,
			266.6,
			-718.5,
			269.8,
			-696.1,
			271.8,
			-672.4,
			270.2,
			-647.8,
			265.4,
			-636.8,
			252.9,
			-622.7,
			-208.7,
			-201.3,
			-221.2,
			-193.4,
			-238.6,
			-184.5,
			-260,
			-181.4,
			-282.3,
			-183.9,
			-304.9,
			-194.9,
			-313.1,
			-204.9,
			-318.7,
			-219.6,
			-328,
			-296.1,
			-333.3,
			-311.8,
			-344.6,
			-324.5,
			-361.6,
			-332.8,
			-380.2,
			-335.5,
			-400.8,
			-330.1,
			-415.4,
			-320.2,
			-424.2,
			-308.7,
			-431.1,
			-295.1,
			-432.4,
			-280.4,
			-429.5,
			-264.6,
			-418.2,
			-239,
			-358.8,
			-121.1,
			-339.7,
			-98.5,
			-321.1,
			-79.6,
			-294.4,
			-56.6,
			-272.6,
			-41.4,
			-245.1,
			-29.8,
			-221.2,
			-22,
			-170.6,
			-15.7
		]
	},
	{
		id: "belgium",
		name: "Belgium",
		length: 6978,
		pts: [
			0,
			0,
			-113.4,
			198.1,
			-114.6,
			207,
			-109.5,
			214.9,
			-99.1,
			218.6,
			-87.4,
			215.4,
			-50.1,
			196.6,
			40.5,
			153.1,
			84.1,
			126.3,
			129.4,
			92.7,
			170,
			58.7,
			202.2,
			23.6,
			375.4,
			-182.9,
			387.6,
			-194.5,
			408.4,
			-207.5,
			445.8,
			-231.6,
			462.1,
			-247.9,
			475.9,
			-269.9,
			484.8,
			-289.9,
			490.7,
			-312.3,
			495.7,
			-353.8,
			498.6,
			-368.5,
			503.6,
			-382.1,
			513.2,
			-399.9,
			598.8,
			-536.7,
			653.2,
			-623.7,
			668.3,
			-656.2,
			678,
			-680.3,
			689.3,
			-719.1,
			757.6,
			-957.6,
			862.4,
			-1319.8,
			886.7,
			-1406.8,
			888,
			-1421,
			885.4,
			-1436.6,
			877.1,
			-1449.2,
			864.9,
			-1459.8,
			849.4,
			-1468.1,
			840.2,
			-1477,
			833.9,
			-1487.5,
			828.9,
			-1503.2,
			829.7,
			-1518.9,
			850.7,
			-1612.8,
			850.2,
			-1629,
			846.9,
			-1643.7,
			835.6,
			-1659.9,
			822.1,
			-1670.9,
			583.3,
			-1836.1,
			568.2,
			-1842.4,
			553.1,
			-1842.8,
			537.2,
			-1838.2,
			524.2,
			-1828.7,
			514.9,
			-1815.1,
			511.2,
			-1801.5,
			510.3,
			-1786.8,
			514.9,
			-1773.1,
			523.3,
			-1759,
			535.5,
			-1749.1,
			639.9,
			-1684.6,
			651.2,
			-1673,
			657.4,
			-1661.5,
			660,
			-1647.9,
			658.7,
			-1631.1,
			615.5,
			-1504.2,
			602.1,
			-1452.4,
			571.5,
			-1292.5,
			556.4,
			-1200.8,
			553.1,
			-1185.1,
			545.5,
			-1168.3,
			535.5,
			-1154.6,
			520.4,
			-1140,
			503.6,
			-1129,
			485.2,
			-1121.6,
			465.9,
			-1118.5,
			403.4,
			-1114.3,
			379.6,
			-1117,
			357.7,
			-1123.2,
			335.6,
			-1132.6,
			317.5,
			-1144.8,
			296.6,
			-1164.1,
			283.2,
			-1183.4,
			268.5,
			-1211.2,
			209.4,
			-1359.1,
			156.6,
			-1490.7,
			145.2,
			-1511.1,
			131.9,
			-1525.3,
			113.4,
			-1535.7,
			95,
			-1540.9,
			77.8,
			-1541.5,
			60.6,
			-1537.8,
			46,
			-1531,
			21.6,
			-1515.3,
			5.7,
			-1508.5,
			-13.6,
			-1505.4,
			-32.9,
			-1507.5,
			-50.5,
			-1513.1,
			-65.6,
			-1523.7,
			-75.2,
			-1535.7,
			-87,
			-1551.9,
			-183.8,
			-1704,
			-193.4,
			-1712.8,
			-205.1,
			-1719.2,
			-219.4,
			-1722.3,
			-235.3,
			-1721.3,
			-249.1,
			-1715,
			-314.5,
			-1667.3,
			-353.1,
			-1639,
			-362.7,
			-1626.5,
			-372.8,
			-1611.2,
			-378.6,
			-1596.5,
			-382.8,
			-1579.2,
			-383.7,
			-1561.4,
			-380.8,
			-1539.9,
			-374,
			-1521.6,
			-365.2,
			-1498,
			-352.2,
			-1462.3,
			-329.6,
			-1422,
			-304.8,
			-1386.8,
			-267.2,
			-1344.5,
			-204.3,
			-1283.1,
			-167.4,
			-1254.3,
			-136,
			-1235.9,
			25.8,
			-1151.5,
			49.3,
			-1136.9,
			71.5,
			-1119.5,
			92.1,
			-1100.2,
			109.6,
			-1079.1,
			126,
			-1057.1,
			147.8,
			-1016.9,
			165.4,
			-978.1,
			205.6,
			-888.4,
			212.7,
			-869,
			217,
			-848.1,
			217.7,
			-821.8,
			213.6,
			-798.3,
			189.7,
			-736.9,
			163.7,
			-669.3,
			132.3,
			-584.9,
			124.3,
			-553.5,
			116.8,
			-516.3,
			112.2,
			-481.7,
			109.2,
			-452.3,
			100,
			-316.6,
			101.7,
			-307.7,
			107.1,
			-301.3,
			115.5,
			-299.2,
			129.7,
			-301.3,
			144.5,
			-301.3,
			154.5,
			-299.2,
			161.2,
			-291.9,
			162.9,
			-283.5,
			158.7,
			-272.5,
			107.1,
			-188.1
		]
	},
	{
		id: "hungary",
		name: "Hungary",
		length: 4376,
		pts: [
			0,
			0,
			-199.7,
			159.7,
			-258.7,
			205.8,
			-264,
			214.7,
			-267.2,
			223.6,
			-266.3,
			233.6,
			-262.3,
			241.4,
			-256.5,
			246.6,
			-248.9,
			250.3,
			-237.8,
			252,
			-221.4,
			252,
			-175.7,
			250.9,
			-145.1,
			245.6,
			-117.1,
			237.3,
			-87.8,
			225.7,
			-65.6,
			213.2,
			-48.8,
			201.6,
			114.2,
			72.6,
			126.2,
			66.4,
			137.7,
			63.7,
			149.3,
			63.7,
			158.6,
			66.9,
			168.8,
			70.6,
			176.8,
			76.8,
			183.5,
			84.2,
			187.9,
			91,
			191.9,
			100.4,
			193.2,
			113.5,
			192.8,
			120.9,
			189.2,
			130.9,
			186.2,
			140.8,
			139.5,
			219.9,
			134.6,
			234.6,
			133.7,
			246.2,
			136.4,
			256.1,
			140,
			268.6,
			144.4,
			280.2,
			195.9,
			383,
			287.4,
			568,
			303.8,
			597.3,
			322.9,
			623,
			346.8,
			650.8,
			351.7,
			658.6,
			355.3,
			666.5,
			356.1,
			675.4,
			353.5,
			685.4,
			311.8,
			842.6,
			310.9,
			854.6,
			312.2,
			866.2,
			315.3,
			877.8,
			320.2,
			888.8,
			329.1,
			897.7,
			339.7,
			905.6,
			350.8,
			911.2,
			361.9,
			913.4,
			375.7,
			912.9,
			389,
			909.7,
			405,
			902.9,
			423.2,
			891.3,
			436.1,
			882.4,
			451.2,
			871.4,
			467.1,
			858.9,
			487.2,
			838,
			572.4,
			745.7,
			576.4,
			736.8,
			577.7,
			729.9,
			577.3,
			722.5,
			572.8,
			716.3,
			565.7,
			709.5,
			559.9,
			703.8,
			557.8,
			698.5,
			558.2,
			689.1,
			560.4,
			678.6,
			591.4,
			561.6,
			598.1,
			546,
			603,
			539.6,
			607.9,
			534,
			614.5,
			528.6,
			622.6,
			526.1,
			637.6,
			523,
			702,
			513.5,
			715.3,
			508.3,
			723.7,
			502.5,
			730.9,
			496.7,
			737.1,
			486.7,
			739.3,
			477.8,
			742,
			467.4,
			742,
			455.8,
			739.7,
			443.2,
			723.7,
			330.6,
			723.3,
			310.6,
			724.6,
			298,
			728.2,
			285,
			733.1,
			272.3,
			796.1,
			171.7,
			802.4,
			156.6,
			803.7,
			146,
			804.2,
			136.1,
			802.8,
			125.7,
			800.6,
			115.1,
			796.1,
			105.6,
			789,
			96.3,
			680.7,
			-25.4,
			584.4,
			-137,
			551.5,
			-173.7,
			543.5,
			-178.4,
			536,
			-179.5,
			528.9,
			-178.4,
			522.7,
			-174.7,
			516.4,
			-169,
			450.7,
			-94.5,
			440.1,
			-84.1,
			389.9,
			-43.1,
			381,
			-38.5,
			372.2,
			-34.8,
			361.5,
			-33.2,
			352.2,
			-34.2,
			339.7,
			-40,
			332.2,
			-48.4,
			326.9,
			-57.4,
			323.7,
			-65.2,
			322.9,
			-75.7,
			324.2,
			-86.2,
			328.6,
			-96.1,
			334.4,
			-104,
			433.4,
			-183.7,
			451.6,
			-200.4,
			456.9,
			-209.4,
			460.9,
			-221.9,
			462.7,
			-236.6,
			461.4,
			-250.2,
			456.9,
			-261.8,
			451.6,
			-272.8,
			443.2,
			-282.2,
			429.4,
			-291.1,
			415.2,
			-296.9,
			399.7,
			-299,
			383.3,
			-296.9,
			368.6,
			-291.1,
			354.9,
			-281.7
		]
	},
	{
		id: "netherlands",
		name: "Netherlands",
		length: 4255,
		pts: [
			0,
			0,
			108.9,
			263.3,
			150.3,
			359.9,
			159.7,
			370.6,
			172.4,
			376.6,
			186.2,
			378.4,
			199,
			375.7,
			211.1,
			367.5,
			219.5,
			357.2,
			224,
			344.3,
			224.4,
			329.9,
			212.3,
			302,
			177.8,
			217.9,
			166.7,
			178.8,
			162.2,
			138,
			164.6,
			99.7,
			161,
			84.2,
			152.5,
			73.7,
			135.5,
			59.9,
			117.3,
			52.7,
			66.8,
			33,
			53.9,
			23.2,
			50.4,
			8.8,
			49.9,
			-4.2,
			55.1,
			-17.5,
			64.9,
			-26.9,
			77.1,
			-31.9,
			95.8,
			-31.5,
			188.2,
			-2,
			231.1,
			6,
			268.1,
			7.2,
			300.8,
			4.8,
			331.7,
			-.4,
			353.8,
			-7.2,
			389.9,
			-14.9,
			423.2,
			-17.8,
			446.8,
			-12.9,
			475.2,
			-5.4,
			509.4,
			11.8,
			549.6,
			38,
			576.8,
			50.9,
			601.1,
			57.9,
			633,
			61.5,
			658.2,
			60.9,
			763.2,
			54.5,
			787.4,
			48.9,
			809.9,
			37.7,
			825.8,
			24,
			836.1,
			9.5,
			846,
			-7.2,
			851.3,
			-26.5,
			853,
			-46.8,
			851.1,
			-66.7,
			845.3,
			-87,
			832.7,
			-109,
			784.4,
			-174.8,
			766.6,
			-204,
			726.3,
			-291.1,
			707,
			-297.9,
			683.1,
			-300.7,
			660.2,
			-299.6,
			633.3,
			-295,
			605.3,
			-285.4,
			575.4,
			-271.1,
			545.8,
			-250,
			527.4,
			-229.6,
			524.1,
			-217.2,
			527,
			-204,
			538.4,
			-187.6,
			554.7,
			-177.1,
			578.7,
			-168.3,
			619.6,
			-161.9,
			659,
			-152,
			695,
			-138.2,
			714.9,
			-124.2,
			722.4,
			-107.4,
			723.4,
			-89.1,
			717,
			-70.8,
			700.3,
			-54.3,
			685.4,
			-49,
			607.8,
			-39.6,
			529.7,
			-39.8,
			446.7,
			-49.8,
			376.6,
			-67.5,
			333.1,
			-81.2,
			285.2,
			-99,
			239.4,
			-118.4,
			202.1,
			-140.6,
			188.4,
			-146.4,
			178.6,
			-144.6,
			169.5,
			-131.9,
			159.7,
			-113.4,
			146.2,
			-105.1,
			129,
			-104.4,
			112.2,
			-112.3,
			103.2,
			-124.4,
			99.1,
			-137.4,
			103.2,
			-163.9,
			140.8,
			-383.4,
			141.6,
			-398.1,
			137.5,
			-413.1,
			130.8,
			-425.8,
			124.4,
			-433.9,
			108.4,
			-444.7,
			91.4,
			-448.6,
			19.2,
			-449.8,
			4.5,
			-449,
			-17,
			-445.7,
			-39.2,
			-438.4,
			-57.4,
			-430.1,
			-81.7,
			-411,
			-97.5,
			-389.8,
			-108.3,
			-371.7,
			-116.2,
			-347.3,
			-118.7,
			-325.8,
			-116.5,
			-290.8,
			-109.8,
			-265.9,
			-5.6,
			-13.1
		]
	},
	{
		id: "italy",
		name: "Italy",
		length: 5787,
		pts: [
			0,
			0,
			36.5,
			428.9,
			53,
			608.7,
			54.8,
			616,
			60,
			620.2,
			66.3,
			621.2,
			74.2,
			620.2,
			81.6,
			619.7,
			88.4,
			620.2,
			93.1,
			623.9,
			96.7,
			629.1,
			97.7,
			633.8,
			97.7,
			639,
			71.9,
			737.1,
			68.2,
			763.8,
			66.8,
			787.9,
			68.7,
			814.2,
			78.3,
			942,
			82.1,
			962.9,
			86.6,
			982.4,
			93.6,
			1003.3,
			102.7,
			1025.9,
			113.3,
			1047.9,
			128.9,
			1072.6,
			145,
			1092.9,
			166.7,
			1116.1,
			190.2,
			1136.5,
			216.4,
			1155.3,
			244.5,
			1171.6,
			276.2,
			1187.3,
			308.1,
			1198.3,
			343.1,
			1208.2,
			382.6,
			1215.1,
			423.2,
			1218.8,
			581,
			1232.4,
			774.4,
			1243.9,
			785.9,
			1244.9,
			791.9,
			1248.2,
			796.9,
			1253.4,
			803.3,
			1276,
			806.1,
			1282.2,
			810.7,
			1286.4,
			818.6,
			1289,
			844.8,
			1293.8,
			873.3,
			1300,
			913.8,
			1313.1,
			1094.7,
			1373.9,
			1110.4,
			1377.6,
			1125.1,
			1377.6,
			1139.4,
			1374.9,
			1149.5,
			1370.8,
			1159.2,
			1365,
			1168.4,
			1358.7,
			1179.9,
			1346.1,
			1186.3,
			1336.2,
			1190.9,
			1324.1,
			1193.3,
			1310.5,
			1201,
			1224.6,
			1215.8,
			1077.8,
			1215.4,
			1064.7,
			1213,
			1056.2,
			1209.4,
			1048.9,
			1203.4,
			1043.7,
			1192.3,
			1036.3,
			1074,
			972.4,
			977.8,
			918.5,
			918,
			885.4,
			888.9,
			868.7,
			856.3,
			845.6,
			832.8,
			827.7,
			812.6,
			809.9,
			707.6,
			719.8,
			633.1,
			652.2,
			475.6,
			513.8,
			380.8,
			430.4,
			367.9,
			417.3,
			362.8,
			409,
			361.9,
			400.6,
			361.9,
			390.6,
			365.1,
			368.6,
			366.1,
			356.6,
			366.1,
			339.3,
			364.7,
			329.8,
			360.9,
			317.8,
			355.4,
			303.7,
			346.2,
			289.4,
			333.8,
			274.8,
			319.6,
			262.8,
			308.1,
			253.9,
			302.1,
			247,
			297.5,
			237.6,
			293.3,
			220.3,
			283.6,
			141.1,
			273.5,
			56.7,
			195.3,
			-700.1,
			192,
			-727.3,
			188.8,
			-740,
			182.4,
			-753,
			173.6,
			-763.6,
			163.5,
			-773,
			149.2,
			-782.4,
			133.6,
			-788.2,
			115.6,
			-791.4,
			100.4,
			-790.3,
			86.2,
			-787.1,
			69.6,
			-780.8,
			53.5,
			-773.5,
			41.5,
			-765.1,
			27.2,
			-754.1,
			11.1,
			-736.8,
			.1,
			-721.1,
			-9.6,
			-704.3,
			-17.9,
			-684.4,
			-25.7,
			-662.4,
			-31.7,
			-639.8,
			-34.5,
			-620.5,
			-37.6,
			-591.1,
			-38.1,
			-561.8,
			-38.6,
			-534,
			-40,
			-478.9,
			-40.9,
			-430.7,
			-40,
			-378.3,
			-34,
			-309.7,
			-11.4,
			-92.6
		]
	},
	{
		id: "azerbaijan",
		name: "Azerbaijan",
		length: 5986,
		pts: [
			0,
			0,
			150.5,
			64.5,
			158.4,
			70.8,
			163.5,
			80.2,
			164.5,
			89.2,
			162,
			102.2,
			122.5,
			187.1,
			79.7,
			281.5,
			37.1,
			378.5,
			30.1,
			383.2,
			21.1,
			384.7,
			-122.8,
			327.1,
			-298.9,
			259,
			-539,
			151,
			-746.1,
			56.2,
			-763.9,
			46,
			-767.4,
			24.2,
			-690.5,
			-163.8,
			-691.3,
			-176.2,
			-743.8,
			-200.3,
			-847.6,
			-244.6,
			-918.2,
			-287.1,
			-958.3,
			-312.5,
			-975.6,
			-333.7,
			-975.1,
			-356.2,
			-964.7,
			-383,
			-968.3,
			-395.4,
			-981.6,
			-408.6,
			-1116.6,
			-511.5,
			-1211.4,
			-584.4,
			-1251.2,
			-613.8,
			-1264.4,
			-624.1,
			-1276.9,
			-624.6,
			-1287.1,
			-612.1,
			-1338.9,
			-463.8,
			-1347.1,
			-440.6,
			-1355.8,
			-437.3,
			-1368.6,
			-441.7,
			-1385.4,
			-432.3,
			-1399,
			-425.9,
			-1424.3,
			-427.3,
			-1439.5,
			-425.3,
			-1446.8,
			-419.3,
			-1450.6,
			-404.3,
			-1460.1,
			-374.8,
			-1470.1,
			-360.4,
			-1484.7,
			-361.8,
			-1544.4,
			-383.3,
			-1598.1,
			-405.1,
			-1717.1,
			-461.1,
			-1804.5,
			-513.7,
			-1826.2,
			-530.2,
			-1839,
			-555.4,
			-1862.2,
			-634.4,
			-1889.5,
			-730.3,
			-1890.8,
			-748.5,
			-1879.1,
			-946.9,
			-1880.3,
			-965.7,
			-1875.5,
			-975.7,
			-1674.7,
			-1081.3,
			-1639.5,
			-1097.8,
			-1600.2,
			-1117.4,
			-1573.4,
			-1128.3,
			-1559.3,
			-1125.1,
			-1546.4,
			-1105.4,
			-1520.1,
			-1057.4,
			-1492,
			-1004.3,
			-1465.5,
			-953.8,
			-1458.3,
			-944.2,
			-1312.9,
			-811.7,
			-1292.1,
			-792.4,
			-1279.6,
			-763.1,
			-1263.6,
			-663.6,
			-1258.3,
			-641.9,
			-1246.7,
			-625,
			-1221.9,
			-606.6,
			-1023.5,
			-453.2,
			-987.1,
			-426.8,
			-965,
			-414.3,
			-900.1,
			-384.3,
			-759.5,
			-324.5,
			-624,
			-265.1,
			-490.2,
			-207.9,
			-386.5,
			-163.5,
			-152.9,
			-63.9
		]
	},
	{
		id: "singapore",
		name: "Singapore",
		length: 4943,
		pts: [
			0,
			0,
			28.5,
			-217.4,
			31.2,
			-245.5,
			28.5,
			-259.4,
			20.8,
			-271.5,
			-14.5,
			-325.4,
			-20.8,
			-334.1,
			-27.5,
			-337.4,
			-35.9,
			-338.4,
			-55.2,
			-337.4,
			-144.5,
			-332.5,
			-282.1,
			-317.8,
			-299.6,
			-313.2,
			-310.6,
			-306.6,
			-319.3,
			-297.1,
			-326.5,
			-278.2,
			-327.5,
			-259.5,
			-326.9,
			-248.4,
			-330.5,
			-242.6,
			-349.7,
			-241.3,
			-369.6,
			-240.8,
			-471.1,
			-235.1,
			-756.9,
			-219.8,
			-791.5,
			-215.7,
			-815.7,
			-209.2,
			-840.6,
			-196.8,
			-942,
			-107.7,
			-985.4,
			-70.7,
			-992.6,
			-64.9,
			-1002.9,
			-63.3,
			-1015.8,
			-65.6,
			-1025.5,
			-72.1,
			-1031.9,
			-78.3,
			-1050.2,
			-134.1,
			-1059.9,
			-175.9,
			-1084.1,
			-302.5,
			-1134,
			-557.1,
			-1136.8,
			-562.4,
			-1140.5,
			-567.1,
			-1147.4,
			-572.1,
			-1155.6,
			-574,
			-1165.7,
			-573.8,
			-1170.4,
			-571.9,
			-1182,
			-557.1,
			-1193.7,
			-540.5,
			-1202.4,
			-521.7,
			-1211.7,
			-512.5,
			-1255.7,
			-477.2,
			-1277.6,
			-457,
			-1291.3,
			-443.8,
			-1299.8,
			-431.9,
			-1308.3,
			-402.9,
			-1307.1,
			-389.3,
			-1304.7,
			-379,
			-1298.7,
			-366.9,
			-1301.8,
			-359.4,
			-1312.9,
			-355.6,
			-1333.3,
			-348.6,
			-1350.9,
			-337.4,
			-1372.5,
			-322.2,
			-1389.1,
			-307.6,
			-1395.1,
			-295.2,
			-1397.9,
			-277.9,
			-1398.6,
			-262.6,
			-1381.7,
			-233.8,
			-1313.5,
			-111.9,
			-1225.8,
			45.7,
			-1210.3,
			74.2,
			-1195.7,
			87.6,
			-1189.7,
			92.5,
			-1169.7,
			96.5,
			-1152,
			85.6,
			-1129.7,
			70.1,
			-1037.7,
			-26.4,
			-1029.5,
			-30.6,
			-1022.7,
			-28.9,
			-1016.4,
			-16.9,
			-980.2,
			54,
			-931.7,
			136.1,
			-922.8,
			149.3,
			-914.2,
			152.4,
			-898.8,
			145.6,
			-889.9,
			140.3,
			-632,
			-8.9,
			-589.9,
			-25,
			-560.6,
			-30.5,
			-196.9,
			-51.9,
			-182.8,
			-49.1,
			-164.4,
			-40.6,
			-149.3,
			-29.9,
			-139.6,
			-12.2,
			-137.2,
			4.6,
			-140,
			44.5,
			-150.4,
			98.7,
			-182,
			186.4,
			-190.5,
			205,
			-196.3,
			220.5,
			-199.4,
			239.4,
			-199.4,
			263.6,
			-194.1,
			317.6,
			-184.9,
			338.8,
			-172.2,
			351.6,
			-161.5,
			352.6,
			-151.9,
			350,
			-141.2,
			337.7,
			-135.4,
			330.1,
			-129.8,
			322.5,
			-119.8,
			314,
			-96.8,
			302.7,
			-77.5,
			297.3,
			-53.2,
			299.7,
			-40.8,
			294.7,
			-34.5,
			285.8,
			-30.8,
			271.5,
			-21,
			151.9
		]
	},
	{
		id: "usa",
		name: "United States",
		length: 5520,
		pts: [
			0,
			0,
			165,
			-131.5,
			210.6,
			-163.5,
			245.9,
			-184.5,
			259,
			-190.7,
			264.1,
			-192.3,
			269.8,
			-191.3,
			274.9,
			-188.1,
			278.3,
			-182.9,
			280,
			-178.1,
			279.5,
			-172.4,
			243.6,
			-69.2,
			227.6,
			-21.5,
			224.8,
			-6.8,
			224.3,
			5.8,
			224.8,
			20.5,
			227.6,
			34.1,
			232.7,
			51.4,
			240.7,
			66,
			249.3,
			79.2,
			261.2,
			92.8,
			274.3,
			102.3,
			292,
			113.3,
			388.1,
			173,
			427.5,
			197.7,
			435.9,
			206,
			443.3,
			216.1,
			449.6,
			224.4,
			454.8,
			236,
			458.7,
			245.9,
			469,
			274.7,
			475.8,
			284.1,
			484.4,
			295.1,
			495.8,
			302.5,
			504.9,
			307.2,
			527.6,
			316.1,
			545.3,
			325,
			555.5,
			332.9,
			561.8,
			340.7,
			567.5,
			351.3,
			569.7,
			363.8,
			573.2,
			385.3,
			574.9,
			399,
			578.3,
			414.1,
			582.9,
			425.1,
			588.6,
			435.7,
			596,
			446.1,
			603.9,
			455.6,
			615.9,
			466,
			629.5,
			476,
			644.3,
			484.4,
			660.2,
			491.1,
			674,
			494.4,
			685.3,
			494.8,
			694.4,
			494.4,
			709.3,
			490.1,
			803.7,
			446.7,
			812.8,
			443,
			822.4,
			443,
			829.8,
			446.1,
			848.7,
			457.7,
			870.8,
			475.5,
			886.8,
			491.7,
			902.7,
			513.2,
			914.7,
			527.3,
			925.5,
			535.7,
			937.5,
			541,
			946.6,
			543.1,
			959.7,
			543.1,
			974.5,
			538.9,
			985.8,
			532.6,
			995,
			523.6,
			1000.1,
			517.4,
			1005.2,
			509.5,
			1009.8,
			500.6,
			1016.6,
			493.3,
			1024.6,
			490.1,
			1032.5,
			490.1,
			1202.7,
			527.8,
			1213.6,
			531.5,
			1220.4,
			535.2,
			1225.5,
			540,
			1325.1,
			660.9,
			1412.7,
			766.9,
			1446.3,
			809.8,
			1460,
			835,
			1461.1,
			841.3,
			1459.5,
			847.1,
			1455.4,
			850.2,
			1450.3,
			853.9,
			1444.7,
			855.4,
			1438.4,
			855,
			1429.9,
			852.9,
			1247.7,
			794.6,
			1120.8,
			759,
			980.7,
			725,
			813.4,
			691.4,
			708.7,
			674.1,
			611.8,
			659.9,
			326.7,
			628.5,
			294.9,
			622.7,
			290.8,
			620.1,
			289.1,
			614.9,
			289.7,
			610.7,
			293.7,
			604.9,
			312.5,
			584,
			377.4,
			494.8,
			405.8,
			448.7,
			407.6,
			441.9,
			405.8,
			432,
			401.8,
			425.1,
			394.4,
			419.9,
			388.1,
			418.3,
			376.2,
			416.8,
			323.3,
			421,
			318.1,
			423.5,
			313.6,
			427.8,
			309.1,
			433,
			305.1,
			440.3,
			294.3,
			469.7,
			289.7,
			481.3,
			282.3,
			491.7,
			247.5,
			527.3,
			242.4,
			531.5,
			236.2,
			534.2,
			229.9,
			535.2,
			195.8,
			538.3,
			189,
			537.9,
			184.9,
			535.2,
			181,
			530.5,
			179.3,
			524.2,
			181.6,
			516.8,
			247.5,
			403.1,
			274.3,
			352.8,
			276.6,
			339.1,
			276,
			325.6,
			273.8,
			314.6,
			270.9,
			303.6,
			263.5,
			283.1,
			253.2,
			260.5,
			246.4,
			251.6,
			235,
			243.3,
			222,
			237,
			167.9,
			212.4,
			157,
			209.7,
			146.3,
			209.2,
			126.4,
			210.7,
			107.5,
			213.4,
			89.3,
			219.2,
			69.4,
			227.1,
			51.7,
			237.5,
			39.8,
			246.4,
			31.8,
			260,
			-30.2,
			347,
			-78.6,
			407.9,
			-84.8,
			414.1,
			-92.2,
			417.3,
			-101.9,
			419.3,
			-110.5,
			418.9,
			-122.4,
			415.6,
			-136.7,
			411,
			-148.6,
			406.3,
			-348.4,
			318.7,
			-359.8,
			310.9,
			-364.3,
			303.6,
			-366.6,
			295.7,
			-364.3,
			289.9,
			-359.8,
			284.7,
			-354.1,
			279.4,
			-249.4,
			195
		]
	},
	{
		id: "mexico",
		name: "Mexico",
		length: 4302,
		pts: [
			0,
			0,
			357.9,
			-49.7,
			474,
			-64.9,
			596.3,
			-75.9,
			655.3,
			-83.3,
			807.3,
			-104.7,
			1072.4,
			-144.1,
			1127,
			-155.1,
			1136.3,
			-158.8,
			1141.3,
			-163,
			1143.8,
			-169.8,
			1144.4,
			-176,
			1134.5,
			-241.6,
			1135.7,
			-247.4,
			1138.9,
			-252.6,
			1166.8,
			-267.8,
			1174.8,
			-272,
			1179.1,
			-278.8,
			1179.1,
			-285.1,
			1173.6,
			-326,
			1164.9,
			-362.7,
			1151.2,
			-398.3,
			1135.7,
			-430.3,
			1014.1,
			-636.8,
			868.2,
			-865.9,
			858.8,
			-881.6,
			857.6,
			-891,
			859.5,
			-898.9,
			863.9,
			-904.7,
			907.3,
			-931.4,
			911.6,
			-935.6,
			912.2,
			-942.4,
			909.2,
			-948.2,
			901.7,
			-954.9,
			820.4,
			-1016.3,
			812.3,
			-1020,
			805.5,
			-1021,
			799.3,
			-1018.9,
			784.4,
			-1009.4,
			781.9,
			-1003.2,
			781.9,
			-990.6,
			819.1,
			-700.2,
			818.6,
			-691.3,
			814.8,
			-683,
			809.2,
			-676.1,
			800.5,
			-669.8,
			757.1,
			-643,
			741.6,
			-628.9,
			732.3,
			-619.5,
			722.9,
			-601.7,
			713,
			-575.4,
			703.1,
			-559.8,
			691.9,
			-548.7,
			679.5,
			-540.9,
			662.7,
			-533.5,
			528.6,
			-513.1,
			513.7,
			-508.4,
			504.5,
			-500.5,
			500.1,
			-495.3,
			496.4,
			-487.9,
			479,
			-434,
			473.4,
			-423.4,
			464.7,
			-413.5,
			443,
			-400.4,
			343.7,
			-346.9,
			315.1,
			-334.9,
			273.5,
			-324.9,
			-59.3,
			-276.7,
			-66.1,
			-274.1,
			-69.7,
			-269.9,
			-72.9,
			-263.1,
			-73.5,
			-254.2,
			-79.1,
			-168.7,
			-85.9,
			-109.5,
			-88.4,
			-102.7,
			-93.3,
			-98,
			-100.2,
			-94.8,
			-108.9,
			-95.9,
			-118.2,
			-104.3,
			-130,
			-122.1,
			-136.9,
			-127.3,
			-144.9,
			-130.4,
			-154.2,
			-130,
			-164.8,
			-125.2,
			-177.1,
			-119.4,
			-189,
			-115.8,
			-245.4,
			-109.5,
			-254.7,
			-106.4,
			-259.2,
			-102.7,
			-262.8,
			-95.9,
			-263.5,
			-89.1,
			-259.8,
			-72.8,
			-251.7,
			-51.4,
			-241.1,
			-33.5,
			-225.6,
			-12,
			-207.6,
			2.7,
			-184.6,
			14.2,
			-163.5,
			19.9,
			-143.1,
			20.5,
			-113.3,
			16.8
		]
	},
	{
		id: "brazil",
		name: "Brazil",
		length: 4298,
		pts: [
			0,
			0,
			58.6,
			-226.9,
			64.9,
			-250.9,
			71.1,
			-264.6,
			85.1,
			-285.5,
			92.3,
			-291.4,
			102.7,
			-295.7,
			113,
			-295.8,
			124.3,
			-293.4,
			130.2,
			-290.3,
			148.5,
			-273.4,
			166.4,
			-253.6,
			173.4,
			-248.4,
			182.6,
			-245.2,
			191.8,
			-244.6,
			205.3,
			-249,
			233.8,
			-266.4,
			256.4,
			-275.8,
			273.2,
			-280.1,
			288.5,
			-282.1,
			302.6,
			-282.9,
			323.3,
			-280.4,
			339,
			-277,
			358.5,
			-270,
			376.7,
			-259.4,
			394.7,
			-245.3,
			409.3,
			-230,
			420.8,
			-213.6,
			429.4,
			-198.3,
			436.5,
			-181,
			464.4,
			-88.8,
			476.2,
			-42.6,
			496.3,
			35.9,
			521,
			136.2,
			564.3,
			300.6,
			579.8,
			359.8,
			590.8,
			401.4,
			595.9,
			420.8,
			597.9,
			433,
			596.6,
			444.4,
			593.8,
			452.2,
			587.6,
			461.5,
			576.4,
			469.2,
			563.3,
			474.7,
			544.5,
			478.6,
			488.2,
			489.7,
			466.2,
			492.1,
			452.6,
			491.1,
			435.9,
			488.8,
			420.1,
			484.1,
			406.1,
			475.9,
			392.9,
			468.1,
			379.7,
			457.2,
			366.9,
			443.1,
			349.5,
			421,
			292.3,
			343.7,
			258.7,
			296.1,
			230.1,
			255.4,
			198.7,
			214.3,
			182.2,
			191.4,
			169.5,
			174.1,
			160.7,
			164.3,
			150.8,
			158.2,
			136.7,
			153.2,
			121.3,
			151.2,
			98,
			151.8,
			82.6,
			154.3,
			70.3,
			158.2,
			59.3,
			163.2,
			40.4,
			173.5,
			31.1,
			181.8,
			24.8,
			190,
			18.8,
			201.9,
			14.3,
			218.1,
			8.6,
			241.8,
			3.9,
			263.6,
			-2.4,
			303.7,
			-3.7,
			320.2,
			-3.4,
			337,
			.6,
			349.8,
			7,
			356.3,
			11.5,
			358.6,
			17.1,
			360.5,
			24.7,
			361.4,
			32.8,
			359.4,
			41.2,
			356,
			64,
			338.7,
			73.2,
			333.3,
			80.3,
			330.2,
			88,
			328.7,
			95,
			328.1,
			102.7,
			329.1,
			113.3,
			333,
			125.8,
			343.4,
			132.9,
			353.8,
			136.6,
			365.3,
			137.2,
			375.1,
			135.7,
			386.4,
			131.4,
			395.3,
			121.7,
			409.6,
			112.8,
			418.5,
			81.6,
			449.1,
			65.5,
			467.6,
			54.4,
			484,
			46.3,
			506,
			40.1,
			533.4,
			37.3,
			550,
			35.7,
			564.9,
			36.8,
			577.1,
			41.5,
			585.4,
			45.5,
			590.4,
			51.9,
			592.6,
			57.2,
			593.9,
			64,
			592.8,
			72,
			589.6,
			110.2,
			546.1,
			143.2,
			509.6,
			148.9,
			504.9,
			161.2,
			496.4,
			172.5,
			491.4,
			181.8,
			488.6,
			193.3,
			486.7,
			204,
			485.5,
			216.4,
			485.4,
			235.7,
			488.1,
			250.5,
			492.9,
			266.1,
			501.9,
			282,
			514.8,
			290.9,
			526.5,
			300.4,
			539.6,
			325.7,
			579.5,
			353.7,
			626.5,
			385.4,
			677.7,
			387.4,
			683.7,
			387.9,
			690.9,
			386,
			697.9,
			382.3,
			705.4,
			375.3,
			712,
			358.7,
			720.7,
			334.6,
			729.4,
			285.6,
			747.9,
			276,
			750.5,
			263.8,
			752.3,
			239.2,
			749.7,
			217.6,
			746,
			170.3,
			735.9,
			154.7,
			730.6,
			123.5,
			717.5,
			108.1,
			710.8,
			71.5,
			691,
			56.9,
			681.1,
			44.5,
			670,
			31.9,
			658.3,
			21.6,
			646.2,
			12.4,
			631.9,
			4.1,
			613.8,
			-2.6,
			594.4,
			-13.2,
			555,
			-24.7,
			505.3,
			-32.4,
			458.5,
			-45.5,
			408.5,
			-54,
			370.9,
			-61.3,
			344.9,
			-63.7,
			326,
			-64.2,
			300.3,
			-62.8,
			269.9,
			-59.5,
			247.1,
			-53.8,
			220.5,
			-43.9,
			182.2,
			-15.1,
			61
		]
	},
	{
		id: "qatar",
		name: "Qatar",
		length: 5421,
		pts: [
			0,
			0,
			-154.8,
			283.3,
			-215.5,
			393.3,
			-219.5,
			413.9,
			-216.9,
			435.2,
			-209.2,
			451.8,
			-197,
			463.9,
			-178.4,
			474.9,
			-157,
			478.3,
			-136.8,
			474.6,
			17.7,
			380.8,
			32.4,
			376.7,
			51.9,
			376.1,
			74.3,
			382.6,
			92.3,
			399.5,
			102.7,
			418,
			105.2,
			436.7,
			101.7,
			571.3,
			103.9,
			589.7,
			109.4,
			605.5,
			116.8,
			620.6,
			127.5,
			633,
			347.8,
			877.2,
			359.9,
			887.1,
			378.7,
			892.3,
			396.8,
			893.8,
			415.1,
			889,
			429.5,
			880.6,
			494.9,
			818.1,
			502.3,
			804.8,
			505.6,
			786.7,
			504.9,
			770.9,
			500.5,
			755.5,
			490.9,
			741.6,
			347.8,
			584.3,
			341.6,
			572.9,
			341.2,
			560.4,
			344.5,
			549.4,
			351.5,
			541.3,
			361.8,
			534.7,
			376.1,
			532.8,
			386,
			535.7,
			399,
			541.6,
			649,
			641.7,
			665.4,
			643.5,
			685.5,
			640.6,
			702.5,
			632.9,
			715.8,
			619.6,
			723.9,
			602.7,
			727.1,
			586,
			726.8,
			571.3,
			722,
			557.3,
			711.7,
			541.1,
			703.2,
			533.1,
			683.7,
			517.2,
			662.1,
			492.3,
			644,
			467.2,
			628.9,
			440.6,
			616.8,
			409.3,
			609.9,
			388,
			602.4,
			350.5,
			596.2,
			334.5,
			585.6,
			320.9,
			574.1,
			312.3,
			558.8,
			305.5,
			416.6,
			270.9,
			404.2,
			263.5,
			394.7,
			255.1,
			389.1,
			241.1,
			386.9,
			227.5,
			389.4,
			207,
			404.9,
			186.8,
			431.4,
			160,
			472.3,
			128.9,
			514.9,
			104.6,
			558.3,
			89.2,
			601.6,
			79.9,
			644,
			76.3,
			690.3,
			80.7,
			902.6,
			104.3,
			922.1,
			100.2,
			944.6,
			89.5,
			961.9,
			76.3,
			978,
			54.3,
			1027.3,
			-37.4,
			1031.3,
			-53.2,
			1031.3,
			-67.5,
			1029.1,
			-82.5,
			1018.9,
			-101.6,
			942.4,
			-225.1,
			932.8,
			-234.3,
			918.5,
			-240.8,
			903.8,
			-245.3,
			883.9,
			-244.5,
			639.7,
			-195.3,
			622.3,
			-195.3,
			605,
			-200.4,
			590.4,
			-210.4,
			580.1,
			-223.2,
			410,
			-553.9,
			396.4,
			-569.7,
			380.9,
			-579.2,
			358.5,
			-582.9,
			341.6,
			-581,
			325,
			-574,
			308.1,
			-559.3
		]
	},
	{
		id: "uae",
		name: "United Arab Emirates",
		length: 5293,
		pts: [
			0,
			0,
			239.6,
			32.5,
			252.2,
			36.7,
			261.7,
			46.6,
			268.3,
			60.3,
			269.5,
			73.8,
			266,
			88.1,
			227.6,
			251.1,
			221,
			268.9,
			212,
			282,
			197.1,
			294.6,
			184.5,
			300.8,
			116.6,
			321.9,
			94,
			333.4,
			77.2,
			344.8,
			62,
			359.2,
			50.6,
			372.6,
			42.1,
			383.8,
			31.8,
			408.5,
			28,
			427.3,
			27.7,
			447.8,
			31.9,
			472,
			39.6,
			497.5,
			56.5,
			562.3,
			62.4,
			610.3,
			63.1,
			644.5,
			60,
			674.1,
			41.3,
			826.2,
			28.8,
			922,
			26.4,
			933.1,
			24.1,
			942.2,
			16.9,
			951.4,
			4.7,
			961.5,
			-2.7,
			964.1,
			-11.2,
			965,
			-19.3,
			963.6,
			-28,
			960.2,
			-34.5,
			953.6,
			-38.5,
			947.5,
			-43.4,
			937.3,
			-58.3,
			893,
			-72.5,
			829,
			-192.3,
			471.7,
			-239.1,
			333.4,
			-265,
			256.2,
			-284.4,
			196.4,
			-304.6,
			122.1,
			-347.4,
			-14.7,
			-388.2,
			-137.9,
			-393,
			-149.9,
			-394.2,
			-158.9,
			-393,
			-164.1,
			-388.4,
			-169.4,
			-378.1,
			-169.7,
			-340,
			-165.1,
			-331.6,
			-165.1,
			-324.8,
			-173.2,
			-303.1,
			-255.5,
			-298.7,
			-271,
			-285,
			-305.1,
			-272.6,
			-329.6,
			-245.7,
			-368.6,
			-215.2,
			-404.2,
			-176.7,
			-437.2,
			-13.7,
			-565.9,
			23.5,
			-596,
			52.7,
			-616.9,
			91.8,
			-642.2,
			125.3,
			-661.5,
			179.4,
			-687.6,
			228.9,
			-709.9,
			302.5,
			-744.7,
			334,
			-757.3,
			351.7,
			-757.5,
			370.4,
			-753.7,
			387.5,
			-743.8,
			396.6,
			-735,
			402.7,
			-726.3,
			408.8,
			-713.5,
			412.2,
			-701.1,
			414.2,
			-689.5,
			412.6,
			-670.4,
			408.8,
			-656.5,
			403.3,
			-643,
			395.3,
			-631,
			384,
			-620.1,
			369.9,
			-610.7,
			355,
			-604.1,
			333.4,
			-601,
			161.7,
			-587.2,
			140.6,
			-584.4,
			131.5,
			-582.4,
			121.9,
			-579,
			29.7,
			-521.4,
			20.3,
			-514.4,
			14.1,
			-506.4,
			7.4,
			-489.3,
			-14.1,
			-388.8,
			-12.7,
			-381,
			-7.7,
			-375.6,
			-.2,
			-373.5,
			76.3,
			-362.1,
			85.3,
			-358.3,
			91.1,
			-355.3,
			97.2,
			-349,
			103.2,
			-337.6,
			104.6,
			-323.5,
			104.9,
			-254,
			99.3,
			-242.1,
			92.4,
			-235,
			82,
			-231,
			67.7,
			-227.8,
			55.3,
			-226.2,
			38.7,
			-225.6,
			22.3,
			-226.8,
			-137.4,
			-251.4,
			-151.2,
			-252.4,
			-168.7,
			-251.7,
			-185.8,
			-248.7,
			-197.6,
			-244.9,
			-205.3,
			-237.7,
			-213.4,
			-229.1,
			-257.3,
			-149.4,
			-279.9,
			-112.9,
			-284.7,
			-102.1,
			-288,
			-87.7,
			-289.1,
			-75.5,
			-289.4,
			-60.8,
			-286.9,
			-50.8,
			-281.1,
			-43.6,
			-273.8,
			-39.9,
			-257.1,
			-36.9
		]
	}
];
// src/venues.ts
const D = {
	ground: "grass",
	runoff: "tarmac",
	traps: .35,
	paint: "plain",
	trees: {
		broad: 1,
		pine: .5,
		palm: 0,
		density: 1
	},
	city: 0,
	tall: 0,
	hills: 1
};
const v = (o) => ({
	...D,
	...o,
	trees: {
		...D.trees,
		...o.trees || {}
	}
});
const VENUES = {
	marrowdale: v({}),
	australia: v({
		traps: .75,
		runoff: "grass",
		margin: 8,
		runoffScale: .8,
		lake: true,
		trees: {
			broad: 1,
			pine: 0,
			palm: .15,
			density: 1.1
		},
		city: .15,
		tall: 25,
		skyline: {
			bearing: 0,
			tall: 160
		},
		hills: 0
	}),
	china: v({
		traps: .3,
		paint: "stripes",
		trees: {
			broad: 1,
			pine: 0,
			palm: 0,
			density: .3
		},
		city: .2,
		tall: 60,
		hills: 0
	}),
	bahrain: v({
		ground: "sand",
		traps: .1,
		sandTraps: true,
		paint: "stripes",
		trees: {
			broad: 0,
			pine: 0,
			palm: 1,
			density: .12
		},
		city: 0,
		tall: 0,
		hills: .5
	}),
	saudi: v({
		ground: "urban",
		street: true,
		traps: 0,
		paint: "plain",
		sea: 270,
		trees: {
			broad: 0,
			pine: 0,
			palm: 1,
			density: .5
		},
		city: .45,
		tall: 45,
		hills: 0
	}),
	monaco: v({
		ground: "urban",
		street: true,
		traps: 0,
		sea: 135,
		trees: {
			broad: .3,
			pine: 0,
			palm: 1,
			density: .35
		},
		city: 1,
		tall: 70,
		hills: 3
	}),
	spain: v({
		ground: "dry",
		traps: .5,
		trees: {
			broad: .4,
			pine: 1,
			palm: 0,
			density: .7
		},
		city: .05,
		tall: 20,
		hills: 1.4
	}),
	canada: v({
		runoff: "grass",
		traps: .15,
		margin: 3,
		runoffScale: .45,
		lake: true,
		sea: 315,
		trees: {
			broad: 1,
			pine: .2,
			palm: 0,
			density: 1.2
		},
		city: 0,
		tall: 0,
		skyline: {
			bearing: 300,
			tall: 180
		},
		hills: .3
	}),
	austria: v({
		traps: .4,
		paint: "stripes",
		trees: {
			broad: .3,
			pine: 1,
			palm: 0,
			density: 1.1
		},
		hills: 3.2
	}),
	britain: v({
		traps: .3,
		paint: "green",
		trees: {
			broad: 1,
			pine: .2,
			palm: 0,
			density: .45
		},
		hills: .2
	}),
	belgium: v({
		traps: .45,
		paint: "green",
		trees: {
			broad: .4,
			pine: 1,
			palm: 0,
			density: 1.7
		},
		hills: 2.6
	}),
	hungary: v({
		ground: "dry",
		traps: .6,
		trees: {
			broad: 1,
			pine: .2,
			palm: 0,
			density: .5
		},
		hills: 1.3
	}),
	netherlands: v({
		ground: "sand",
		traps: 1,
		sandTraps: true,
		margin: 10,
		sea: 285,
		trees: {
			broad: .2,
			pine: 1,
			palm: 0,
			density: .35
		},
		city: .1,
		tall: 15,
		hills: .7
	}),
	italy: v({
		traps: .5,
		trees: {
			broad: 1,
			pine: .15,
			palm: 0,
			density: 2
		},
		hills: 0
	}),
	azerbaijan: v({
		ground: "urban",
		street: true,
		traps: 0,
		sea: 150,
		trees: {
			broad: .3,
			pine: 0,
			palm: .6,
			density: .25
		},
		city: 1,
		tall: 55,
		skyline: {
			bearing: 20,
			tall: 190
		},
		hills: .6
	}),
	singapore: v({
		ground: "urban",
		street: true,
		traps: 0,
		sea: 105,
		trees: {
			broad: .6,
			pine: 0,
			palm: 1,
			density: .45
		},
		city: 1,
		tall: 120,
		skyline: {
			bearing: 200,
			tall: 250
		},
		hills: 0
	}),
	usa: v({
		ground: "dry",
		traps: .2,
		paint: "stripes",
		trees: {
			broad: 1,
			pine: 0,
			palm: 0,
			density: .3
		},
		hills: .4
	}),
	mexico: v({
		ground: "dry",
		runoff: "grass",
		traps: .1,
		margin: 8,
		runoffScale: .7,
		trees: {
			broad: 1,
			pine: .3,
			palm: .2,
			density: .7
		},
		city: .6,
		tall: 30,
		hills: 2
	}),
	brazil: v({
		runoff: "grass",
		traps: .2,
		margin: 10,
		lake: true,
		trees: {
			broad: 1,
			pine: 0,
			palm: .3,
			density: .6
		},
		city: .65,
		tall: 40,
		hills: 1.2
	}),
	qatar: v({
		ground: "sand",
		traps: .6,
		sandTraps: true,
		paint: "stripes",
		trees: {
			broad: 0,
			pine: 0,
			palm: 1,
			density: .15
		},
		city: 0,
		tall: 0,
		skyline: {
			bearing: 180,
			tall: 200
		},
		hills: .2
	}),
	uae: v({
		ground: "sand",
		traps: .05,
		paint: "stripes",
		lake: true,
		trees: {
			broad: 0,
			pine: 0,
			palm: 1,
			density: .4
		},
		city: .2,
		tall: 35,
		hills: 0
	})
};
function venueStyle(id) {
	return VENUES[id] || VENUES.marrowdale;
}
// src/track.ts
const ROAD_HALF = 7.5;
/** Layout scale: the control points below were drawn for a 3.2 km lap; 1.4 makes it 4.5 km, a real F1 length. */
const S = 1.4;
const C = (x, z) => [x * S, z * S];
/** Every circuit in the game, the made-up one first. */
const CIRCUITS = [{
	id: "marrowdale",
	name: "Marrowdale Ring",
	length: 4510
}, ...REAL_CIRCUITS.map((c) => ({
	id: c.id,
	name: c.name,
	length: c.length
}))];
function circuitName(id) {
	return (CIRCUITS.find((c) => c.id === id) || CIRCUITS[0]).name;
}
const CTRL = [
	[0, 0],
	[0, 250],
	[0, 500],
	[0, 680],
	[10, 760],
	[60, 800],
	[130, 790],
	[170, 740],
	[200, 660],
	[260, 610],
	[340, 600],
	[420, 640],
	[470, 720],
	[540, 760],
	[620, 740],
	[660, 680],
	[650, 600],
	[600, 520],
	[590, 430],
	[620, 340],
	[640, 250],
	[620, 150],
	[560, 90],
	[520, 40],
	[530, -40],
	[500, -110],
	[420, -150],
	[320, -170],
	[220, -200],
	[130, -230],
	[60, -200],
	[15, -130]
];
function catmull(P, per) {
	const out = [];
	const N = P.length;
	for (let i = 0; i < N; i++) {
		const p0 = P[(i - 1 + N) % N], p1 = P[i], p2 = P[(i + 1) % N], p3 = P[(i + 2) % N];
		for (let s = 0; s < per; s++) {
			const t = s / per, t2 = t * t, t3 = t2 * t;
			const f = (k) => .5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
			out.push([f(0), f(1)]);
		}
	}
	return out;
}
/** Resample to equal spacing. */
function resample(pts, step) {
	const out = [];
	const N = pts.length;
	let acc = 0;
	out.push(pts[0]);
	let carry = 0;
	for (let i = 0; i < N; i++) {
		const a = pts[i], b = pts[(i + 1) % N];
		const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
		let t = step - carry;
		while (t < L) {
			out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]);
			t += step;
		}
		carry = L - (t - step);
		acc += L;
	}
	if (Math.hypot(out[out.length - 1][0] - out[0][0], out[out.length - 1][1] - out[0][1]) < step * .5) out.pop();
	return out;
}
/** Centre line of a real circuit: a centripetal Catmull-Rom spline through the surveyed points (they are 5 to 700 m
*  apart, dense in the corners), so a long sweep drawn with few points turns evenly along each piece instead of
*  kinking at the points. Then 2 m apart like the made-up circuit, with a light smoothing on top. */
function realLine(pts) {
	const P = [];
	for (let k = 0; k < pts.length; k += 2) P.push([pts[k], pts[k + 1]]);
	const N = P.length, out = [];
	for (let i = 0; i < N; i++) {
		const p0 = P[(i - 1 + N) % N], p1 = P[i], p2 = P[(i + 1) % N], p3 = P[(i + 2) % N];
		const tj = (a, b) => Math.max(.001, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
		const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
		const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / .5));
		for (let s = 0; s < steps; s++) {
			const t = t1 + (t2 - t1) * s / steps;
			const f = (k) => {
				const A1 = (t1 - t) / (t1 - t0) * p0[k] + (t - t0) / (t1 - t0) * p1[k];
				const A2 = (t2 - t) / (t2 - t1) * p1[k] + (t - t1) / (t2 - t1) * p2[k];
				const A3 = (t3 - t) / (t3 - t2) * p2[k] + (t - t2) / (t3 - t2) * p3[k];
				const B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2;
				const B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3;
				return (t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2;
			};
			out.push([f(0), f(1)]);
		}
	}
	let L = resample(out, 1);
	const n = L.length;
	for (let pass = 0; pass < 2; pass++) {
		const sm = [];
		for (let i = 0; i < n; i++) {
			let x = 0, z = 0;
			for (let k = -3; k <= 3; k++) {
				const q = L[(i + k + n) % n];
				x += q[0];
				z += q[1];
			}
			sm.push([x / 7, z / 7]);
		}
		L = sm;
	}
	return resample(L, 2);
}
const boxSmooth = (g, r) => {
	const n = g.length, t = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		let s = 0;
		for (let k = -r; k <= r; k++) s += g[(i + k + n) % n];
		t[i] = s / (2 * r + 1);
	}
	g.set(t);
};
const minFilter = (g, r) => {
	const n = g.length, t = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		let m = 1e400;
		for (let k = -r; k <= r; k++) m = Math.min(m, g[(i + k + n) % n]);
		t[i] = m;
	}
	return t;
};
function buildTrackData(id = "marrowdale") {
	const real = REAL_CIRCUITS.find((c) => c.id === id);
	if (!real) id = "marrowdale";
	const name = circuitName(id);
	const pts = real ? realLine(real.pts) : resample(catmull(CTRL.map(([x, z]) => C(x, z)), 40), 2);
	const n = pts.length;
	const px = new Float32Array(n), pz = new Float32Array(n), tx = new Float32Array(n), tz = new Float32Array(n);
	const dist = new Float32Array(n), curv = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		px[i] = pts[i][0];
		pz[i] = pts[i][1];
	}
	let d = 0;
	for (let i = 0; i < n; i++) {
		const a = (i - 1 + n) % n, b = (i + 1) % n;
		let dx = px[b] - px[a], dz = pz[b] - pz[a];
		const l = Math.hypot(dx, dz);
		tx[i] = dx / l;
		tz[i] = dz / l;
		dist[i] = d;
		d += Math.hypot(px[b] - px[i], pz[b] - pz[i]);
	}
	const length = d;
	for (let i = 0; i < n; i++) {
		const a = (i - 3 + n) % n, b = (i + 3) % n;
		const ang = Math.atan2(tz[b], tx[b]) - Math.atan2(tz[a], tx[a]);
		curv[i] = Math.atan2(Math.sin(ang), Math.cos(ang)) / 12;
	}
	boxSmooth(curv, 6);
	const wrapI = (k) => (k % n + n) % n;
	const straightFrom = (dir, maxSteps) => {
		let best = 10;
		for (let k = 10; k < maxSteps; k += 5) {
			const e = wrapI(dir * k);
			const ex = px[e] - px[0], ez = pz[e] - pz[0], el = Math.hypot(ex, ez);
			let dev = 0;
			for (let j = 1; j < k; j += 2) {
				const q = wrapI(dir * j);
				dev = Math.max(dev, Math.abs(((px[q] - px[0]) * ez - (pz[q] - pz[0]) * ex) / el));
			}
			if (dev > 1.5) break;
			best = k;
		}
		return best * 2;
	};
	const fwd = straightFrom(1, Math.floor(500)), back = straightFrom(-1, Math.floor(200));
	const pitFrom = real ? -Math.min(back - 10, 300) : -120, pitTo = real ? Math.max(60, fwd - 40) : 640 * S;
	const inPit = (i) => {
		const dd = dist[i] > length / 2 ? dist[i] - length : dist[i];
		return dd > pitFrom && dd < pitTo;
	};
	const CELL = 40;
	const grid = /* @__PURE__ */ new Map();
	const key = (gx, gz) => gx * 100003 + gz;
	for (let i = 0; i < n; i += 2) {
		const k = key(Math.floor(px[i] / CELL), Math.floor(pz[i] / CELL));
		let a = grid.get(k);
		if (!a) grid.set(k, a = []);
		a.push(i);
	}
	const nearestOther = (x, z, i0, minSep) => {
		const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
		let bd = 1e400;
		for (let ax = -3; ax <= 3; ax++) for (let az = -3; az <= 3; az++) {
			const a = grid.get(key(gx + ax, gz + az));
			if (!a) continue;
			for (const j of a) {
				let sep = Math.abs(dist[j] - dist[i0]);
				sep = Math.min(sep, length - sep);
				if (sep < minSep) continue;
				const dd = (x - px[j]) ** 2 + (z - pz[j]) ** 2;
				if (dd < bd) bd = dd;
			}
		}
		return Math.sqrt(bd);
	};
	const freeL = new Float32Array(n), freeR = new Float32Array(n);
	for (let i = 0; i < n; i++) for (const side of [1, -1]) {
		let f = 120;
		for (let lat = 4; lat <= 120; lat += 2) if (nearestOther(px[i] - tz[i] * lat * side, pz[i] + tx[i] * lat * side, i, Math.max(150, lat * 4)) <= lat) {
			f = lat;
			break;
		}
		(side > 0 ? freeL : freeR)[i] = f;
	}
	const capL = minFilter(freeL, 12), capR = minFilter(freeR, 12);
	const kerbL = new Uint8Array(n), kerbR = new Uint8Array(n);
	const style = venueStyle(id);
	const gravelL = new Float32Array(n), gravelR = new Float32Array(n);
	const trapL = new Uint8Array(n), trapR = new Uint8Array(n);
	{
		const thr = 1 / (200 * S);
		const groups = [];
		let s0 = 0;
		while (s0 < n && Math.abs(curv[s0]) > thr) s0++;
		let st = -1;
		for (let s2 = s0; s2 <= s0 + n; s2++) {
			const on = s2 < s0 + n && Math.abs(curv[s2 % n]) > thr;
			if (on && st < 0) st = s2;
			if (!on && st >= 0) {
				let peak = 0, sum = 0;
				for (let k = st; k < s2; k++) {
					peak = Math.max(peak, Math.abs(curv[k % n]));
					sum += curv[k % n];
				}
				groups.push({
					a: st,
					b: s2,
					peak,
					side: sum > 0 ? -1 : 1,
					w: 30 * (style.runoffScale ?? 1),
					kind: style.runoff === "grass" ? 2 : 0
				});
				st = -1;
			}
		}
		const order = groups.slice().sort((x, y) => x.peak - y.peak);
		const nTrap = Math.round(style.traps * order.length);
		order.forEach((g, r) => {
			if (r < nTrap) g.kind = 1;
		});
		if (style.street) order.forEach((g, r) => {
			g.w = r >= order.length - 3 ? 16 : 0;
			g.kind = 0;
		});
		for (const g of groups) {
			if (g.w <= 0) continue;
			const gw = g.side > 0 ? gravelL : gravelR, tk = g.side > 0 ? trapL : trapR;
			for (let k = g.a - 14; k <= g.b + 56; k++) {
				const j = (k % n + n) % n;
				gw[j] = Math.max(gw[j], g.w);
				if (g.kind === 1 || tk[j] === 0) tk[j] = g.kind;
			}
		}
	}
	{
		const thr = 1 / (170 * S);
		let st = -1;
		let s0 = 0;
		while (s0 < n && Math.abs(curv[s0]) > thr) s0++;
		for (let s2 = s0; s2 <= s0 + n; s2++) {
			const i = s2 % n;
			const on = s2 < s0 + n && Math.abs(curv[i]) > thr;
			if (on && st < 0) st = s2;
			if (!on && st >= 0) {
				let apex = st, sum = 0;
				for (let k = st; k < s2; k++) {
					if (Math.abs(curv[k % n]) > Math.abs(curv[apex % n])) apex = k;
					sum += curv[k % n];
				}
				const inside = sum > 0 ? kerbL : kerbR, outside = sum > 0 ? kerbR : kerbL;
				const half = Math.max(8, Math.min(16, Math.round((s2 - st) / 3)));
				for (let k = apex - half; k <= apex + half; k++) inside[(k % n + n) % n] = 1;
				for (let k = apex + 2; k <= s2 + 10; k++) outside[(k % n + n) % n] = 1;
				st = -1;
			}
		}
	}
	for (let i = 0; i < n; i++) if (inPit(i)) {
		gravelL[i] = gravelR[i] = 0;
		if (Math.abs(dist[i] > length / 2 ? dist[i] - length : dist[i]) > 20) kerbL[i] = kerbR[i] = 0;
	}
	const SIDE_MIN = 10.4;
	for (let i = 0; i < n; i++) {
		gravelL[i] = Math.min(gravelL[i], Math.max(0, capL[i] - 3 - SIDE_MIN - 6));
		gravelR[i] = Math.min(gravelR[i], Math.max(0, capR[i] - 3 - SIDE_MIN - 6));
	}
	boxSmooth(gravelL, 8);
	boxSmooth(gravelR, 8);
	let roomL = 0, roomR = 0;
	for (let i = 0; i < n; i++) if (inPit(i)) {
		roomL += Math.min(freeL[i], 90);
		roomR += Math.min(freeR[i], 90);
	}
	const pitSide = real ? roomR >= roomL ? -1 : 1 : -1;
	const barrierL = new Float32Array(n), barrierR = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const c = curv[i];
		const inner = c !== 0 ? 1 / Math.abs(c) - 4 : 999;
		const margin = style.margin ?? (style.street ? 1.6 : 15);
		let L = 8.9 + margin + gravelL[i];
		let R = 8.9 + margin + gravelR[i];
		if (c > 0) L = Math.min(L, inner);
		else if (c < 0) R = Math.min(R, inner);
		if (inPit(i)) {
			L = ROAD_HALF + (pitSide > 0 ? 19.5 : 9);
			R = ROAD_HALF + (pitSide > 0 ? 9 : 19.5);
		}
		barrierL[i] = L;
		barrierR[i] = R;
	}
	boxSmooth(barrierL, 10);
	boxSmooth(barrierR, 10);
	for (let i = 0; i < n; i++) {
		barrierL[i] = Math.max(SIDE_MIN, Math.min(barrierL[i], capL[i] - 2));
		barrierR[i] = Math.max(SIDE_MIN, Math.min(barrierR[i], capR[i] - 2));
	}
	let crashD = 430;
	if (real) {
		let bestLen = 0, bestStart = 0, runStart = -1;
		for (let s2 = 0; s2 < 2 * n; s2++) {
			const i = s2 % n;
			const straight = Math.abs(curv[i]) < 1 / 1500;
			if (straight && runStart < 0) runStart = s2;
			if ((!straight || s2 === 2 * n - 1) && runStart >= 0) {
				const len = (s2 - runStart) * 2;
				if (len > bestLen && len < length) {
					bestLen = len;
					bestStart = runStart;
				}
				runStart = -1;
			}
		}
		crashD = (bestStart * 2 + Math.max(150, Math.min(430, bestLen - 220))) % length;
	}
	let x0 = 1e400, x1 = -1e400, z0 = 1e400, z1 = -1e400;
	for (let i = 0; i < n; i++) {
		x0 = Math.min(x0, px[i]);
		x1 = Math.max(x1, px[i]);
		z0 = Math.min(z0, pz[i]);
		z1 = Math.max(z1, pz[i]);
	}
	const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, radius = Math.hypot(x1 - x0, z1 - z0) / 2;
	return {
		id,
		name,
		n,
		px,
		pz,
		tx,
		tz,
		dist,
		length,
		curv,
		kerbL,
		kerbR,
		gravelL,
		gravelR,
		trapL,
		trapR,
		barrierL,
		barrierR,
		freeL,
		freeR,
		pitFrom,
		pitTo,
		pitSide,
		crashD,
		cx,
		cz,
		radius,
		inPit,
		style,
		meshes: [],
		shadowCasters: [],
		query(x, z, hint) {
			let best = hint, bd = 1e400;
			const scan = (a, b) => {
				for (let k = a; k <= b; k++) {
					const i = (k % n + n) % n;
					const dx = x - px[i], dz = z - pz[i];
					const dd = dx * dx + dz * dz;
					if (dd < bd) {
						bd = dd;
						best = i;
					}
				}
			};
			scan(hint - 25, hint + 25);
			if (bd > 3600) {
				bd = 1e400;
				scan(0, n - 1);
			}
			const i = best;
			const lat = -(x - px[i]) * tz[i] + (z - pz[i]) * tx[i];
			const a = Math.abs(lat);
			let surface = style.ground === "sand" ? "sand" : "grass";
			if (a <= 7.5) surface = "road";
			else if (a <= 8.9 && (lat > 0 ? kerbL[i] : kerbR[i])) surface = "kerb";
			else {
				const gw = lat > 0 ? gravelL[i] : gravelR[i], trap = lat > 0 ? trapL[i] : trapR[i];
				const past = a > 9.5;
				if (gw > 2 && a <= 9.5 + gw) surface = trap === 1 && past ? "gravel" : trap === 2 && past ? surface : "runoff";
				else if (a <= 8.5) surface = "runoff";
				else if (style.street) surface = "runoff";
			}
			if (surface === "grass" && inPit(i) && a < 13.5) surface = "road";
			return {
				i,
				lat,
				surface,
				d: dist[i]
			};
		},
		sample(dd) {
			dd = (dd % length + length) % length;
			let lo = 0, hi = n - 1;
			while (lo < hi) {
				const m = lo + hi + 1 >> 1;
				if (dist[m] <= dd) lo = m;
				else hi = m - 1;
			}
			const i = lo, j = (i + 1) % n;
			const seg = (j === 0 ? length : dist[j]) - dist[i];
			const t = seg > 0 ? (dd - dist[i]) / seg : 0;
			return {
				x: px[i] + (px[j] - px[i]) * t,
				z: pz[i] + (pz[j] - pz[i]) * t,
				tx: tx[i],
				tz: tz[i],
				i
			};
		}
	};
}
// src/race.ts
const G = 9.81;
const KA = .003521875;
const KD = .0009953125;
const LINE_W = 6.75;
const LANE_W = 6.55;
const CAR_LEN = 5.6;
const PASS_MAX = 4.5;
const AID_MU = 1.05 * 1.75 * Number(globalThis.process?.env?.AID_M || .94);
const AID_KA = .00345;
const ALAT = Number(globalThis.process?.env?.AI_ALAT) || 31;
const latV = (k, mu) => k < 1e-6 ? 97 : Math.sqrt(ALAT * Math.min(1, mu / 1.84) / k);
const aidV = (k) => {
	const den = k - AID_MU * AID_KA;
	return den <= 1e-6 ? 97 : Math.sqrt(AID_MU * G / den);
};
const wrap = (x, L) => {
	x %= L;
	if (x > L / 2) x -= L;
	if (x < -L / 2) x += L;
	return x;
};
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
/** Minimum-curvature racing line across the track width, as a lateral offset per track point (+ = left). */
var RacingLine = class RacingLine {
	T;
	lat;
	k;
	n;
	constructor(T, given) {
		this.T = T;
		const n = T.n;
		this.n = n;
		const lat = given ?? new Float32Array(n);
		if (!given) this.optimise(lat);
		this.lat = lat;
		const x = (i) => T.px[i] - T.tz[i] * lat[i], z = (i) => T.pz[i] + T.tx[i] * lat[i];
		const raw = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			const a = (i - 4 + n) % n, b = (i + 4) % n;
			const ax = x(a), az = z(a), bx = x(i), bz = z(i), cx = x(b), cz = z(b);
			const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
			const d = Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az);
			raw[i] = d > 1e-6 ? 2 * cr / d : 0;
		}
		this.k = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			let s = 0;
			for (let j = -3; j <= 3; j++) s += raw[(i + j + n) % n];
			this.k[i] = s / 7;
		}
	}
	optimise(lat) {
		const T = this.T, n = this.n;
		const P = (i) => {
			i = (i + n) % n;
			return [T.px[i] - T.tz[i] * lat[i], T.pz[i] + T.tx[i] * lat[i]];
		};
		const relax = (i, mx, mz, w) => {
			const l = -(mx - T.px[i]) * T.tz[i] + (mz - T.pz[i]) * T.tx[i];
			lat[i] = clamp(lat[i] + (l - lat[i]) * w, -6.75, LINE_W);
		};
		for (const k of [
			40,
			20,
			10
		]) for (let it = 0; it < 80; it++) for (let i = 0; i < n; i++) {
			const a = P(i - k), b = P(i + k);
			relax(i, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, .7);
		}
		for (const k of [
			24,
			14,
			8,
			5,
			3
		]) for (let it = 0; it < 220; it++) for (let i = 0; i < n; i++) {
			const a = P(i - k), b = P(i + k), a2 = P(i - 2 * k), b2 = P(i + 2 * k);
			relax(i, (4 * (a[0] + b[0]) - a2[0] - b2[0]) / 6, (4 * (a[1] + b[1]) - a2[1] - b2[1]) / 6, .35);
		}
	}
	/** The same line driven a little differently, for one driver: a bit narrower through the bends and a slow sway
	*  across the road on the straights, so the cars do not all sit on one line. */
	style(seed) {
		const r = (k) => {
			const x = Math.sin(seed * 78.233 + k * 37.719) * 43758.5453;
			return x - Math.floor(x);
		};
		const T = this.T, L = T.length, n = this.n, lat = new Float32Array(n);
		const tight = r(1) * .22;
		const w = [[
			.5 + r(2) * .9,
			250 + r(3) * 300,
			r(4) * 6.28
		], [
			r(5) * .7,
			600 + r(6) * 500,
			r(7) * 6.28
		]].map(([a, len, ph]) => [
			a,
			2 * Math.PI * Math.round(L / len) / L,
			ph
		]);
		for (let i = 0; i < n; i++) {
			const base = this.lat[i] * (1 - tight), d = T.dist[i];
			let sway = 0;
			for (const [a, f, ph] of w) sway += a * Math.sin(d * f + ph);
			lat[i] = base + sway * (1 - Math.abs(base) / LINE_W);
		}
		return new RacingLine(T, lat);
	}
	/** lateral offset of the line at track distance d (interpolated) */
	latAt(d) {
		const T = this.T;
		const L = T.length;
		d = (d % L + L) % L;
		const i = T.sample(d).i, j = (i + 1) % T.n;
		const seg = (j === 0 ? L : T.dist[j]) - T.dist[i];
		const t = seg > 0 ? (d - T.dist[i]) / seg : 0;
		return this.lat[i] + (this.lat[j] - this.lat[i]) * t;
	}
	/** Speed the car can hold on the line at each point, for a driver using `mu` of grip. */
	profile(mu, brakeMu, accel = true) {
		const T = this.T, n = T.n;
		const v = new Float32Array(n);
		const ds = new Float32Array(n);
		for (let i = 0; i < n; i++) {
			const j = (i + 1) % n;
			const x0 = T.px[i] - T.tz[i] * this.lat[i], z0 = T.pz[i] + T.tx[i] * this.lat[i];
			const x1 = T.px[j] - T.tz[j] * this.lat[j], z1 = T.pz[j] + T.tx[j] * this.lat[j];
			ds[i] = Math.hypot(x1 - x0, z1 - z0);
		}
		for (let i = 0; i < n; i++) {
			let k = 0;
			for (let j = -2; j <= 2; j++) k = Math.max(k, Math.abs(this.k[(i + j + n) % n]));
			const den = k - mu * KA;
			v[i] = Math.min(den <= 1e-6 ? 97 : Math.min(97, Math.sqrt(mu * G / den)), aidV(k) * Math.sqrt(Math.min(1, mu / 1.84)), latV(k, mu));
		}
		for (let pass = 0; pass < 2; pass++) for (let s = 2 * n - 1; s >= 0; s--) {
			const i = s % n, j = (i + 1) % n;
			const vj = v[j];
			const aTot = brakeMu * (G + KA * vj * vj);
			const aLat = vj * vj * Math.abs(this.k[j]);
			const aLong = Math.sqrt(Math.max(0, aTot * aTot - aLat * aLat)) * .92 + KD * vj * vj;
			v[i] = Math.min(v[i], Math.sqrt(vj * vj + 2 * aLong * ds[i]));
		}
		if (!accel) return v;
		for (let pass = 0; pass < 2; pass++) for (let s = 0; s < 2 * n; s++) {
			const i = s % n, j = (i + 1) % n;
			const vi = v[i];
			const aTot = mu * (G + KA * vi * vi) * .62;
			const aLat = vi * vi * Math.abs(this.k[i]);
			const aGrip = Math.sqrt(Math.max(0, aTot * aTot - aLat * aLat));
			const aPow = 693780 / (800 * Math.max(vi, 6));
			const acc = Math.max(.5, Math.min(aGrip, aPow) - KD * vi * vi);
			v[j] = Math.min(v[j], Math.sqrt(vi * vi + 2 * acc * ds[i]));
		}
		return v;
	}
};
/** One AI driver: follows its own version of the racing line at its own pace, races other cars and gets itself out
*  of trouble. */
var AIDriver = class {
	line;
	pace;
	prof;
	brk;
	off = 0;
	offTarget = 0;
	passing = null;
	passSide = 1;
	moving = false;
	switched = false;
	shutT = 0;
	holdUntil = -1;
	lastDefend = -10;
	defendOff = 0;
	waitRejoin = false;
	waitT = 0;
	mu;
	brakeMu;
	dbg = "";
	forceOff = null;
	react;
	vary = 1;
	varyT = 0;
	constructor(line, pace, seed) {
		this.line = line;
		this.pace = pace;
		this.mu = (Number(globalThis.process?.env?.AI_MU) || 1.84) * pace;
		this.brakeMu = (Number(globalThis.process?.env?.AI_BMU) || 1.66) * pace;
		const r = Math.sin(seed * 12.9898) * 43758.5453;
		const f = r - Math.floor(r);
		this.react = .16 + f * .16;
		this.brakeMu *= .96 + f * 7.31 % 1 * .05;
		this.prof = line.profile(this.mu, this.brakeMu);
		this.brk = line.profile(this.mu, this.brakeMu, false);
	}
	/** Tyre and weather grip for this race (1 = medium tyre, dry): the driver uses the same share of the grip there is. */
	setGrip(g) {
		if (g === 1) return;
		this.mu *= g;
		this.brakeMu *= g;
		this.prof = this.line.profile(this.mu, this.brakeMu);
		this.brk = this.line.profile(this.mu, this.brakeMu, false);
	}
	profAt(d, prof = this.prof) {
		const T = this.line.T;
		const s = T.sample(d);
		const j = (s.i + 1) % T.n;
		const L = T.length;
		const seg = (j === 0 ? L : T.dist[j]) - T.dist[s.i];
		const t = seg > 0 ? ((d % L + L) % L - T.dist[s.i]) / seg : 0;
		return prof[s.i] + (prof[j] - prof[s.i]) * clamp(t, 0, 1);
	}
	/** Fastest speed allowed now so the car can still make every bend of the path it is about to drive (off the
	*  racing line the bends are tighter, so the racing-line speeds would be too fast there). */
	pathSpeed(me, spd) {
		const T = this.line.T, n = T.n, lat = this.line.lat;
		const mu = this.mu * this.vary, bmu = this.brakeMu;
		const horizon = 30 + spd * spd / (2 * bmu * G * 1.1);
		const step = 4;
		const offNow = me.lat - this.line.lat[me.hint], Ld = 6 + spd * .3;
		const offAt = (s) => {
			const plan = this.off + (this.offTarget - this.off) * Math.min(1, s / 35);
			return offNow + (plan - offNow) * Math.min(1, s / Ld);
		};
		const P = (k, s) => {
			const i = (me.hint + k) % n;
			const l = clamp(lat[i] + offAt(s), -6.55 - .6, 7.1499999999999995);
			return [T.px[i] - T.tz[i] * l, T.pz[i] + T.tx[i] * l];
		};
		let vAllow = 999;
		let prev = P(0, 0), cur = P(step, 8);
		for (let k = step; k * 2 <= horizon; k += step) {
			const next = P(k + step, (k + step) * 2);
			const cr = (cur[0] - prev[0]) * (next[1] - prev[1]) - (cur[1] - prev[1]) * (next[0] - prev[0]);
			const dd = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) * Math.hypot(next[0] - cur[0], next[1] - cur[1]) * Math.hypot(next[0] - prev[0], next[1] - prev[1]);
			const kap = dd > 1e-6 ? Math.abs(2 * cr / dd) : 0;
			const den = kap - mu * KA;
			const vmax = Math.min((den <= 1e-6 ? 97 : Math.sqrt(mu * G / den)) * .98, aidV(kap), latV(kap, mu));
			const dec = bmu * (G + KA * vmax * vmax) * .8;
			vAllow = Math.min(vAllow, Math.sqrt(vmax * vmax + 2 * dec * Math.max(0, k * 2 - 6)));
			prev = cur;
			cur = next;
		}
		return vAllow;
	}
	drive(me, cars, time, dt, out) {
		const T = this.line.T, L = T.length;
		const spd = Math.max(0, me.v.fwdSpeed);
		this.varyT -= dt;
		if (this.varyT <= 0) {
			this.varyT = 4 + Math.random() * 4;
			this.vary = 1 - Math.random() * .012;
		}
		const lineHere = this.line.latAt(me.d);
		const offRoad = Math.abs(me.lat) > 7.9;
		let vCap = 999;
		let block = null, blockGap = 1e9;
		let lo = -6.55, hi = LANE_W;
		for (const o of cars) {
			if (o === me || o.out || o.finished && o.spd < 5) continue;
			const gap = wrap(o.d - me.d, L);
			if (gap < -5.6 * 1.6 || gap > 90) continue;
			if (Math.abs(o.lat) > 10.9 && Math.abs(gap) > CAR_LEN) continue;
			if (Math.abs(gap) < CAR_LEN * 1.3) {
				const need = 2.8, sep = o.lat - me.lat;
				if (Math.abs(sep) < 3.4) {
					if (sep >= 0) hi = Math.min(hi, o.lat - need);
					else lo = Math.max(lo, o.lat + need);
					if (gap > .5 && Math.abs(sep) < 2.3) vCap = Math.min(vCap, o.spd - 1.5);
				}
				continue;
			}
			const Ldn = 6 + spd * .3, offNow = me.lat - lineHere, f = Math.min(1, Math.max(0, gap) / Ldn);
			const myLatThere = clamp(this.line.latAt(o.d) + offNow + (this.offTarget - offNow) * f, -6.55 - .6, 7.1499999999999995);
			const closing = Math.max(0, spd - o.spd);
			const margin = 2.5 + Math.min(1.5, closing * .06);
			if (gap > 0 && (Math.abs(o.lat - myLatThere) < margin || Math.abs(o.lat - me.lat) < margin - .2 && gap < 25 + closing)) {
				if (gap < blockGap) {
					blockGap = gap;
					block = o;
				}
				const want = 3 + spd * .3;
				const free = gap - CAR_LEN - want;
				vCap = Math.min(vCap, o.spd + (free > 0 ? Math.sqrt(16 * free) : free * 1.5));
			}
		}
		const squeezed = lo > hi;
		if (squeezed) lo = hi = (lo + hi) / 2;
		if (!this.passing && block && blockGap < 20 + spd * 1.3) {
			const theirPace = block.ai ? block.ai.profAt(me.d + 40) * block.ai.pace : block.spd;
			if (spd > block.spd + 1 || this.profAt(me.d + 40) * this.pace > theirPace + .4) {
				this.passing = block;
				this.moving = false;
				this.switched = false;
			}
		}
		if (this.passing) {
			const tgt = this.passing, g = wrap(tgt.d - me.d, L);
			let bendAt = 999, bendSide = 0;
			for (let s = 10; s <= 250; s += 10) {
				const k = this.line.k[T.sample(me.d + s).i];
				if (Math.abs(k) > 1 / 180) {
					bendAt = s;
					bendSide = Math.sign(k);
					break;
				}
			}
			const room = (sd) => {
				const goal = clamp(tgt.lat + sd * 3, -6.55, LANE_W);
				if (Math.abs(goal - tgt.lat) < 2.6 || Math.abs(goal - this.line.latAt(tgt.d)) > PASS_MAX) return NaN;
				for (const o of cars) {
					if (o === me || o === tgt) continue;
					const og = wrap(o.d - me.d, L);
					if (og > -5.6 * 1.5 && og < g + 30 && Math.abs(o.lat - goal) < 2.6) return NaN;
				}
				return goal;
			};
			if (g < -5.6 * 1.5 || g > 120) this.passing = null;
			else {
				const calm = Math.abs(this.line.k[me.hint]) < 1 / 300 && bendAt > 30;
				if (!this.moving && calm && time > this.holdUntil && (g < 12 || g < 30 && bendAt > 50)) {
					const first = bendSide || (me.lat >= tgt.lat ? 1 : -1);
					for (const sd of [first, -first]) if (!Number.isNaN(room(sd))) {
						this.passSide = sd;
						this.moving = true;
						this.shutT = 0;
						break;
					}
				}
				let goal = this.moving ? room(this.passSide) : NaN;
				this.shutT = this.moving && Number.isNaN(goal) ? this.shutT + dt : 0;
				if (this.shutT > .6) {
					if (!this.switched && calm && bendAt > 60 && !Number.isNaN(room(-this.passSide))) {
						this.passSide = -this.passSide;
						this.switched = true;
						goal = room(this.passSide);
					} else {
						this.moving = false;
						this.holdUntil = time + 1;
					}
					this.shutT = 0;
				}
				if (this.moving) {
					if (!Number.isNaN(goal)) this.offTarget = goal - this.line.latAt(tgt.d);
				} else if (time < this.holdUntil) {} else if (calm && bendAt > 40 && g < 60) this.offTarget = clamp(tgt.lat - this.line.latAt(tgt.d), -4.5, PASS_MAX);
				else this.offTarget = 0;
			}
		}
		if (!this.passing) {
			this.offTarget = 0;
			for (const o of cars) {
				if (o === me) continue;
				const g = wrap(o.d - me.d, L);
				if (g < -5.6 * 1.6 && g > -20 && o.spd > spd + 1.5 && time - this.lastDefend > 5) {
					const side = Math.sign(o.lat - lineHere);
					if (side !== 0) {
						this.defendOff = side * 1.4;
						this.lastDefend = time;
					}
				}
			}
			if (time - this.lastDefend < 2.5) this.offTarget = this.defendOff;
		}
		if (this.forceOff !== null) this.offTarget = this.forceOff;
		this.offTarget = clamp(this.offTarget, -2 * LANE_W, 2 * LANE_W);
		if (lo > -6.55 || hi < LANE_W) this.offTarget = clamp(this.offTarget, lo - lineHere, hi - lineHere);
		if (offRoad) {
			const side = Math.sign(me.lat);
			const edge = side * 6.2;
			let traffic = false;
			for (const o of cars) {
				if (o === me) continue;
				const g = wrap(o.d - me.d, L);
				if (g > -90 && g < 8 && Math.abs(o.lat - edge) < 4 && o.spd > spd + 4) {
					traffic = true;
					break;
				}
			}
			this.waitT = traffic ? this.waitT + dt : 0;
			if (this.waitT > 3) traffic = false;
			const tgt = traffic ? side * Math.max(Math.min(Math.abs(me.lat), 10.5), 9.3) : edge;
			this.off = this.offTarget = tgt - lineHere;
			this.waitRejoin = traffic;
		} else this.waitRejoin = false;
		const rate = (1 + spd * .035) / (1 + Math.abs(this.line.k[me.hint]) * 80) * dt;
		this.off += clamp(this.offTarget - this.off, -rate, rate);
		const look = spd * .12 + 2;
		const vBrk = this.profAt(me.d + look, this.brk);
		let vT = (me.v.tow < .97 ? vBrk : Math.max(this.profAt(me.d + look), Math.min(spd, vBrk))) * this.vary;
		if (Math.abs(this.off) > .3 || Math.abs(this.offTarget) > .3) vT = Math.min(vT, this.pathSpeed(me, spd));
		if (squeezed) vT = Math.min(vT, spd - 2);
		if (time < 40 && block && blockGap < 35) vT *= .95;
		vT = Math.min(vT, vCap);
		if (offRoad) vT = Math.min(vT, this.waitRejoin ? 12 : 26);
		if (Math.abs(wrap(me.heading - me.trackHeading, Math.PI * 2)) > 1.3) vT = Math.min(vT, 8);
		const Ld = 6 + spd * .3;
		const dT = me.d + Ld;
		const s = T.sample(dT);
		const latT = offRoad ? lineHere + this.off : clamp(this.line.latAt(dT) + this.off, -6.55 - .6, 7.1499999999999995);
		const tx = s.x - s.tz * latT, tz = s.z + s.tx * latT;
		const p = me.v.vis.root.position;
		const dx = tx - p.x, dz = tz - p.z;
		const dist = Math.max(2, Math.hypot(dx, dz));
		const alpha = wrap(Math.atan2(dx, dz) - me.heading, Math.PI * 2);
		const kappa = 2 * Math.sin(alpha) / dist;
		const vC = Math.max(4, spd);
		const Lw = CAR.frontZ - CAR.rearZ;
		const maxSteer = .34 / (1 + spd * .045) + .035;
		const aMax = 1.05 * 1.75 * (G + .6 * spd * spd * 4.6 / 800);
		const blend = clamp((spd - 6) / 8, 0, 1);
		const stHigh = kappa * vC / Math.min(maxSteer * vC / Lw, aMax / vC);
		const stLow = Math.atan(kappa * Lw) / maxSteer;
		out.steer = clamp(stLow + (stHigh - stLow) * blend, -1, 1);
		this.dbg = `off=${this.off.toFixed(1)} offT=${this.offTarget.toFixed(1)} line=${lineHere.toFixed(1)} vT=${(vT * 3.6).toFixed(0)} prof=${(this.profAt(me.d + look) * 3.6).toFixed(0)} cap=${(vCap * 3.6).toFixed(0)} lo=${lo.toFixed(1)} hi=${hi.toFixed(1)} pass=${this.passing?.driver.code ?? "-"}${this.moving ? this.passSide > 0 ? "L" : "R" : ""} def=${(time - this.lastDefend).toFixed(1)}`;
		const e = vT - spd;
		if (e > 0) {
			out.throttle = clamp(.35 + e * .5, 0, 1);
			out.brake = 0;
		} else {
			out.throttle = e > -1 ? clamp(.3 + e * .3, 0, 1) : 0;
			out.brake = e < -.6 ? clamp(-e * .22, 0, 1) : 0;
		}
		const vel = me.v.body.getLinearVelocity();
		if (spd > 10) {
			const slip = wrap(Math.atan2(vel.x, vel.z) - me.heading, Math.PI * 2);
			if (Math.abs(slip) > .14) {
				out.throttle = Math.min(out.throttle, Math.abs(slip) > .25 ? 0 : .2);
				out.brake = Math.min(out.brake, .3);
				if (Math.abs(slip) > .25) out.steer = clamp(slip * 2.5, -1, 1);
			}
		}
		out.noReverse = true;
	}
};
/** Runs a race: grid, start lights, progress, positions, finish order. */
var Race = class {
	T;
	laps;
	cars = [];
	line;
	phase = "grid";
	time = 0;
	phaseT = 0;
	lightsOn = 0;
	outDelay = 1;
	finishOrder = [];
	leaderDone = false;
	inputs = [];
	onContact = null;
	/** Putting a car back on the track keeps its damage (Grand Prix: only a repair fixes the car). */
	keepDamage = false;
	constructor(T, laps, line) {
		this.T = T;
		this.laps = laps;
		this.line = line ?? new RacingLine(T);
	}
	add(driver, v, isAI, seed) {
		const c = {
			idx: this.cars.length,
			driver,
			v,
			ai: isAI ? new AIDriver(this.line.style(seed), driver.pace, seed) : null,
			hint: 0,
			d: 0,
			lat: 0,
			spd: 0,
			heading: 0,
			trackHeading: 0,
			prog: 0,
			lastD: 0,
			finished: false,
			finishT: 0,
			out: false,
			outT: 0,
			pos: this.cars.length + 1,
			bestLap: 1e400,
			lastLap: 1e400,
			lapStart: 0,
			lapsDone: 0,
			stuckT: 0,
			respawns: 0,
			contacts: 0
		};
		this.cars.push(c);
		this.inputs.push({
			throttle: 0,
			brake: 1,
			steer: 0
		});
		return c;
	}
	/** Grid slot k (0 = pole): two staggered columns, 8 m apart, behind the start line. */
	gridSlot(k) {
		const back = 14 + k * 8;
		const lat = k % 2 === 0 ? 2.6 : -2.6;
		const d = this.T.length - back;
		const s = this.T.sample(d);
		return {
			pos: new Vector3(s.x - s.tz * lat, .03, s.z + s.tx * lat),
			heading: Math.atan2(s.tx, s.tz),
			d,
			lat,
			back
		};
	}
	/** order: car indexes in grid order */
	start(order) {
		order.forEach((ci, k) => {
			const c = this.cars[ci];
			const g = this.gridSlot(k);
			c.v.reset(g.pos, g.heading, 0);
			c.hint = this.T.query(g.pos.x, g.pos.z, 0).i;
			c.d = g.d;
			c.lastD = g.d;
			c.lat = g.lat;
			c.prog = -g.back;
			c.spd = 0;
			c.finished = false;
			c.finishT = 0;
			c.out = false;
			c.outT = 0;
			c.pos = k + 1;
			c.bestLap = 1e400;
			c.lastLap = 1e400;
			c.lapStart = 0;
			c.lapsDone = 0;
			c.stuckT = 0;
			c.respawns = 0;
			c.contacts = 0;
			if (c.ai) {
				c.ai.off = 0;
				c.ai.offTarget = 0;
				c.ai.passing = null;
			}
		});
		this.phase = "grid";
		this.phaseT = 0;
		this.time = 0;
		this.lightsOn = 0;
		this.finishOrder = [];
		this.leaderDone = false;
		this.outDelay = .6 + Math.random() * 1.8;
	}
	get player() {
		return this.cars.find((c) => !c.ai);
	}
	/** Before each physics step: AI inputs (the player's inputs are passed in) and each car's preStep. */
	preStep(dt, playerInput) {
		this.phaseT += dt;
		if (this.phase === "grid" && this.phaseT > 1) {
			this.phase = "lights";
			this.phaseT = 0;
		}
		if (this.phase === "lights") {
			this.lightsOn = Math.min(5, 1 + Math.floor(this.phaseT));
			if (this.phaseT >= 5 + this.outDelay) {
				this.phase = "go";
				this.phaseT = 0;
				this.lightsOn = 0;
				this.time = 0;
			}
		}
		const racing = this.phase === "go" || this.phase === "done";
		if (racing) this.time += dt;
		for (const c of this.cars) {
			c.v.tow = 1;
			if (c.spd < 25) continue;
			for (const o of this.cars) {
				if (o === c || o.out) continue;
				const g = wrap(o.d - c.d, this.T.length);
				if (g > CAR_LEN && g < 45 && Math.abs(o.lat - c.lat) < 1.6) c.v.tow = Math.min(c.v.tow, 1 - .35 * (1 - g / 45));
			}
		}
		for (const c of this.cars) {
			const inp = this.inputs[c.idx];
			if (c.out) c.v.setGhost(true);
			if (!racing || c.out) {
				inp.throttle = 0;
				inp.brake = 1;
				inp.steer = 0;
				inp.noReverse = true;
			} else if (!c.ai) {
				inp.throttle = playerInput.throttle;
				inp.brake = playerInput.brake;
				inp.steer = playerInput.steer;
				inp.noReverse = playerInput.noReverse;
			} else if (this.time < c.ai.react) {
				inp.throttle = 0;
				inp.brake = 1;
				inp.steer = 0;
			} else if (c.finished && this.time - c.finishT > 1) {
				c.ai.drive(c, this.cars, this.time, dt, inp);
				inp.throttle = Math.min(inp.throttle, c.spd > 40 ? 0 : .5);
			} else c.ai.drive(c, this.cars, this.time, dt, inp);
			c.v.preStep(dt, inp);
		}
	}
	/** After each physics step: progress, laps, positions, finish, recovery. */
	postStep(dt) {
		const T = this.T, L = T.length;
		const racing = this.phase === "go" || this.phase === "done";
		for (const c of this.cars) {
			c.v.postStep(dt);
			const root = c.v.vis.root;
			const p = root.position;
			const q = T.query(p.x, p.z, c.hint);
			c.hint = q.i;
			c.d = ((q.d + (p.x - T.px[q.i]) * T.tx[q.i] + (p.z - T.pz[q.i]) * T.tz[q.i]) % L + L) % L;
			c.lat = q.lat;
			c.spd = c.v.speed;
			const qt = root.rotationQuaternion ?? Quaternion.Identity();
			const fx = 2 * (qt.x * qt.z + qt.w * qt.y), fz = 1 - 2 * (qt.x * qt.x + qt.y * qt.y);
			c.heading = Math.atan2(fx, fz);
			c.trackHeading = Math.atan2(T.tx[q.i], T.tz[q.i]);
			let dd = wrap(c.d - c.lastD, L);
			c.lastD = c.d;
			if (Math.abs(dd) > 40) dd = 0;
			if (!racing) continue;
			c.prog += dd;
			while (!c.finished && !c.out && c.prog >= (c.lapsDone + 1) * L) {
				c.lastLap = this.time - c.lapStart;
				c.bestLap = Math.min(c.bestLap, c.lastLap);
				c.lapsDone++;
				c.lapStart = this.time;
				if (c.lapsDone >= this.laps) {
					c.finished = true;
					c.finishT = this.time;
					this.finishOrder.push(c);
					this.phase = "done";
				}
			}
			this.recover(c, dt);
		}
		this.cars.slice().sort((a, b) => {
			if (a.finished && b.finished) return a.finishT - b.finishT;
			if (a.finished) return -1;
			if (b.finished) return 1;
			if (a.out || b.out) return a.out && b.out ? b.outT - a.outT : a.out ? 1 : -1;
			return b.prog - a.prog;
		}).forEach((c, i) => {
			c.pos = i + 1;
		});
	}
	/** AI cars that are stuck, beached or facing the wrong way for too long get put back on the track. */
	recover(c, dt) {
		if (!c.ai || c.finished || c.out) return;
		const wrongWay = Math.abs(wrap(c.heading - c.trackHeading, Math.PI * 2)) > 1.6;
		const up = c.v.vis.root.rotationQuaternion ? 1 - 2 * (c.v.vis.root.rotationQuaternion.x ** 2 + c.v.vis.root.rotationQuaternion.z ** 2) : 1;
		const offTrack = Math.abs(c.lat) > 9.5;
		if ((c.spd < 3 || wrongWay || up < .3) && this.time > 3) c.stuckT += dt;
		else if (offTrack && this.time > 3) c.stuckT += dt * .5;
		else c.stuckT = Math.max(0, c.stuckT - dt * 2);
		if (c.stuckT < 3.5) return;
		if (this.respawn(c, c.stuckT >= 10)) c.respawns++;
	}
	/** Put a car back on the racing line a little behind where it is: never on top of another car, and (unless forced)
	*  only when no moving car is coming up behind. Returns false if there is no safe spot yet. */
	respawn(c, force = false) {
		const L = this.T.length;
		let dR = NaN;
		for (const back of [
			5,
			20,
			35,
			-15,
			50
		]) {
			const dd = c.d - back, lt = this.line.latAt(dd);
			let ok = true;
			for (const o of this.cars) {
				if (o === c || o.out) continue;
				const g = wrap(o.d - dd, L);
				if (Math.abs(g) < 12 && Math.abs(o.lat - lt) < 4) {
					ok = false;
					break;
				}
				if (!force && o.spd >= 8 && g > -45 && g < 12 && Math.abs(o.lat) < 9.5) {
					ok = false;
					break;
				}
			}
			if (ok) {
				dR = dd;
				break;
			}
		}
		if (Number.isNaN(dR)) return false;
		const s = this.T.sample(dR);
		const lat = this.line.latAt(dR);
		c.v.reset(new Vector3(s.x - s.tz * lat, .03, s.z + s.tx * lat), Math.atan2(s.tx, s.tz), 12, this.keepDamage && !c.ai);
		c.stuckT = 0;
		c.lastD = (dR % L + L) % L;
		c.prog -= wrap(c.d - c.lastD, L);
		c.d = c.lastD;
		c.hint = s.i;
		if (c.ai) {
			c.ai.off = 0;
			c.ai.offTarget = 0;
			c.ai.passing = null;
		}
		return true;
	}
	/** Gap in seconds from car a back to car b (b behind), from distance and b's average speed. */
	gap(a, b) {
		if (a.finished && b.finished) return b.finishT - a.finishT;
		const vAvg = Math.max(20, b.prog / Math.max(1, this.time));
		return Math.max(0, (a.prog - b.prog) / vAvg);
	}
	/** Estimated race time for a car still running (for the results table). */
	estimate(c) {
		if (c.finished) return c.finishT;
		const vAvg = Math.max(20, c.prog / Math.max(1, this.time));
		return this.time + (this.laps * this.T.length - c.prog) / vAvg;
	}
};
// src/teams.ts
const DRIVERS = [
	{
		name: "You",
		code: "YOU",
		num: 27,
		team: 0,
		pace: 1
	},
	{
		name: "Ilse Varga",
		code: "VAR",
		num: 28,
		team: 0,
		pace: .975
	},
	{
		name: "Tomas Lindqvist",
		code: "LIN",
		num: 4,
		team: 1,
		pace: .995
	},
	{
		name: "Ade Okafor",
		code: "OKA",
		num: 15,
		team: 1,
		pace: .98
	},
	{
		name: "Remy Moreau",
		code: "MOR",
		num: 8,
		team: 2,
		pace: .99
	},
	{
		name: "Kai Takeda",
		code: "TAK",
		num: 21,
		team: 2,
		pace: .972
	},
	{
		name: "Lena Brandt",
		code: "BRA",
		num: 3,
		team: 3,
		pace: 1
	},
	{
		name: "Marco Castell",
		code: "CAS",
		num: 19,
		team: 3,
		pace: .985
	},
	{
		name: "Niko Saari",
		code: "SAA",
		num: 6,
		team: 4,
		pace: .978
	},
	{
		name: "Jonah Haldane",
		code: "HAL",
		num: 30,
		team: 4,
		pace: .968
	},
	{
		name: "Sofia Quintero",
		code: "QUI",
		num: 11,
		team: 5,
		pace: .988
	},
	{
		name: "Pavel Ivanic",
		code: "IVA",
		num: 23,
		team: 5,
		pace: .965
	},
	{
		name: "Hugo Ferrant",
		code: "FER",
		num: 9,
		team: 6,
		pace: .96
	},
	{
		name: "Mei Arakawa",
		code: "ARA",
		num: 17,
		team: 6,
		pace: .97
	},
	{
		name: "Diego Albarran",
		code: "ALB",
		num: 12,
		team: 7,
		pace: .982
	},
	{
		name: "Erik Holm",
		code: "HOL",
		num: 25,
		team: 7,
		pace: .962
	},
	{
		name: "Clara Weiss",
		code: "WEI",
		num: 7,
		team: 8,
		pace: .992
	},
	{
		name: "Samir Nadeau",
		code: "NAD",
		num: 33,
		team: 8,
		pace: .958
	},
	{
		name: "Ruby Calloway",
		code: "CAL",
		num: 14,
		team: 9,
		pace: .976
	},
	{
		name: "Otto Lindgren",
		code: "LGR",
		num: 41,
		team: 9,
		pace: .955
	}
];
// tools/race-test.ts
if (process.env.SEED) {
	let a = Number(process.env.SEED) >>> 0;
	Math.random = () => {
		a = a + 0x6d2b79f5 >>> 0;
		let t = a;
		t = Math.imul(t ^ t >>> 15, t | 1);
		t ^= t + Math.imul(t ^ t >>> 7, t | 61);
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}
const wasm = fs.readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) });
const engine = new NullEngine();
const scene = new Scene(engine);
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const pe = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const ground = new TransformNode("groundCol", scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -.5, 0), Quaternion.Identity(), new Vector3(2e4, 1, 2e4), scene);
gs.filterMembershipMask = MASK.GROUND;
gb.shape = gs;
const T = buildTrackData(process.env.CIRCUIT);
const t0 = performance.now();
const line = new RacingLine(T);
console.log(`racing line built in ${(performance.now() - t0).toFixed(0)} ms; widest ${Math.max(...Array.from(line.lat).map(Math.abs)).toFixed(1)} m from centre`);
let made = 0;
function makeCar() {
	const k = made++;
	const wheels = [
		0,
		1,
		2,
		3
	].map((i) => {
		const pivot = new TransformNode("p" + i, scene);
		const spin = new TransformNode("s" + i, scene);
		spin.parent = pivot;
		return {
			pivot,
			spin,
			meshes: [],
			arms: [],
			front: i < 2,
			left: i % 2 === 1
		};
	});
	const root = new Mesh$1("car" + k, scene);
	root.metadata = { carIdx: k };
	const vis = {
		root,
		body: new Mesh$1("b", scene),
		nose: new Mesh$1("n", scene),
		frontWing: new Mesh$1("fw", scene),
		rearWing: new Mesh$1("rw", scene),
		wheels,
		mats: {},
		allMeshes: []
	};
	const v = new Vehicle(scene, vis, T, {
		steering: true,
		abs: true,
		tc: true
	});
	v.damage = false;
	return v;
}
if (!process.argv.includes("race")) {
	const v = makeCar();
	const offs = (process.env.OFFS ?? "").split(",").filter((x) => x).map(Number);
	for (const [pace, fo] of offs.length ? offs.map((o) => [1, o]) : [
		[.955, null],
		[.98, null],
		[1, null]
	]) {
		const ai = new AIDriver(line, pace, 1);
		ai.forceOff = fo;
		const r = new Race(T, 2, line);
		const c = r.add({
			name: "solo",
			code: "SOL",
			num: 1,
			team: 0,
			pace
		}, v, true, 1);
		c.ai = ai;
		r.start([0]);
		r.phase = "go";
		r.time = 0;
		let off = 0, maxLat = 0, worstD = 0, worstV = 0;
		const lapEnds = [];
		while (r.time < 2.5 * T.length / 50 + 20 && !c.finished) {
			r.preStep(FIXED, {
				throttle: 0,
				brake: 0,
				steer: 0
			});
			pe._step(FIXED);
			r.postStep(FIXED);
			if (Math.abs(c.lat) > 8.9) off += FIXED;
			if (Math.abs(c.lat) > maxLat) {
				maxLat = Math.abs(c.lat);
				worstD = c.d;
				worstV = c.spd;
			}
			if (c.lapsDone > lapEnds.length) lapEnds.push(r.time);
		}
		console.log(`solo pace ${pace}${fo !== null ? " offset " + fo + " m" : ""}: lap 1 (standing start) ${lapEnds[0]?.toFixed(2)} s, lap 2 ${(lapEnds[1] - lapEnds[0]).toFixed(2)} s, widest ${maxLat.toFixed(1)} m at ${worstD.toFixed(0)} m (${(worstV * 3.6).toFixed(0)} km/h), ${off.toFixed(1)} s off track, respawns ${c.respawns}`);
	}
	v.body.dispose();
}
if (!process.argv.includes("solo")) {
	const laps = Number(process.env.RACE_LAPS) || 3;
	const race = new Race(T, laps, line);
	const cars = [];
	for (let i = 0; i < 20; i++) {
		const v = makeCar();
		const c = race.add(DRIVERS[i], v, true, i + 1);
		cars.push(c);
	}
	const contacts = [];
	cars.forEach((c) => {
		c.v.onCarHit = (o, imp) => {
			const b = cars.find((x) => x.v.vis.root.metadata.carIdx === o);
			if (c.idx < b.idx && process.env.DBG) console.log(`  hit t=${race.time.toFixed(1)} ${c.driver.code}(d=${c.d.toFixed(0)},lat=${c.lat.toFixed(1)},v=${(c.spd * 3.6).toFixed(0)}) ${b.driver.code}(d=${b.d.toFixed(0)},lat=${b.lat.toFixed(1)},v=${(b.spd * 3.6).toFixed(0)}) ${(imp / 800).toFixed(1)} m/s`);
			if (c.idx < b.idx) contacts.push({
				t: race.time,
				a: c.driver.code,
				b: b.driver.code,
				imp
			});
		};
	});
	const order = [
		6,
		2,
		16,
		4,
		10,
		14,
		7,
		3,
		8,
		0,
		18,
		1,
		5,
		13,
		11,
		9,
		15,
		12,
		17,
		19
	];
	if (process.env.PARK) {
		cars.forEach((c, i) => {
			c.v.reset(new Vector3(6e3 + i * 40, 2, 6e3), 0);
			c.v.body.setMotionType(PhysicsMotionType.STATIC);
		});
		for (let k = 0; k < 60; k++) pe._step(FIXED);
		cars.forEach((c) => c.v.body.setMotionType(PhysicsMotionType.DYNAMIC));
	}
	race.start(order);
	const offT = new Array(20).fill(0);
	const wasOff = new Array(20).fill(false);
	let steps = 0, stepMs = 0, overtakes = 0;
	let prevPos = cars.map((c) => c.pos);
	const posLog = [];
	const noInput = {
		throttle: 0,
		brake: 0,
		steer: 0
	};
	while (race.time < laps * Math.max(110, T.length / 35) + 60) {
		const a = performance.now();
		race.preStep(FIXED, noInput);
		pe._step(FIXED);
		race.postStep(FIXED);
		stepMs += performance.now() - a;
		steps++;
		if (race.phase !== "go" && race.phase !== "done") continue;
		if (process.env.RETIRE && !cars[0].out && race.time > Number(process.env.RETIRE)) {
			cars[0].out = true;
			cars[0].outT = race.time;
			console.log(`  ${cars[0].driver.code} retires at t=${race.time.toFixed(1)} in P${cars[0].pos}`);
		}
		if (process.env.DBGCAR && steps % 15 === 0) {
			const c = cars.find((x) => x.driver.code === process.env.DBGCAR);
			if (race.time > Number(process.env.T0 ?? 0) && race.time < Number(process.env.T1 ?? 999)) console.log(`  ${c.driver.code} t=${race.time.toFixed(2)} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} in=${race.inputs[c.idx].throttle.toFixed(2)}/${race.inputs[c.idx].brake.toFixed(2)}/${race.inputs[c.idx].steer.toFixed(2)} ${c.ai.dbg}`);
		}
		cars.forEach((c, i) => {
			const isOff = Math.abs(c.lat) > 8.9;
			if (isOff) {
				if (process.env.DBG && !wasOff[i]) console.log(`  off: t=${race.time.toFixed(1)} ${c.driver.code} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} km/h near: ${cars.filter((o) => o !== c && Math.abs((o.d - c.d + 1.5 * T.length) % T.length - T.length / 2) < 15).map((o) => o.driver.code + "(" + ((o.d - c.d + 1.5 * T.length) % T.length - T.length / 2).toFixed(0) + "," + o.lat.toFixed(1) + ")").join(" ")}`);
				offT[i] += FIXED;
			}
			wasOff[i] = isOff;
		});
		const pos = cars.map((c) => c.pos);
		for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) if (prevPos[i] > prevPos[j] && pos[i] < pos[j] && !cars[i].finished && !cars[j].finished) overtakes++;
		prevPos = pos;
		if (steps % 1800 === 0) posLog.push(`t=${race.time.toFixed(0)}s: ` + cars.slice().sort((x, y) => x.pos - y.pos).slice(0, 6).map((c) => c.driver.code).join(" "));
		if (cars.every((c) => c.finished || c.out)) break;
	}
	console.log(`\nRACE ${laps} laps, 20 cars. Start order: ${order.map((i) => DRIVERS[i].code).join(" ")}`);
	for (const l of posLog) console.log("  " + l);
	const res = cars.slice().sort((x, y) => x.pos - y.pos);
	const winner = res[0];
	for (const c of res) {
		const t = c.out ? "OUT (retired)" : c.finished ? c === winner ? fmt(c.finishT) : "+" + (c.finishT - winner.finishT).toFixed(1) + " s" : `DNF (${(c.prog / T.length).toFixed(2)} laps)`;
		console.log(`  P${String(c.pos).padStart(2)} ${c.driver.code} pace ${c.driver.pace.toFixed(3)}  ${t.padEnd(12)} best ${fmt(c.bestLap)}  off ${offT[c.idx].toFixed(1)} s  respawns ${c.respawns}  grid P${order.indexOf(c.idx) + 1}`);
	}
	const inc = [];
	for (const x of contacts) {
		const o = inc.find((i) => i.a === x.a && i.b === x.b && x.t - i.t1 < 1.5);
		if (o) {
			o.t1 = x.t;
			o.imp = Math.max(o.imp, x.imp);
			o.n++;
		} else inc.push({
			a: x.a,
			b: x.b,
			t0: x.t,
			t1: x.t,
			imp: x.imp,
			n: 1
		});
	}
	const hard = inc.filter((x) => x.imp > 2400);
	console.log(`finished ${cars.filter((c) => c.finished).length}/20; overtakes ${overtakes}; car-to-car incidents ${inc.length} (hard ones, > 3 m/s: ${hard.length}); respawns ${cars.reduce((a, c) => a + c.respawns, 0)}`);
	for (const x of inc.slice(0, 12)) console.log(`  contact t=${x.t0.toFixed(1)}-${x.t1.toFixed(1)} ${x.a}-${x.b} ${(x.imp / 800).toFixed(1)} m/s x${x.n}`);
	console.log(`physics step with 20 cars: ${(stepMs / steps).toFixed(3)} ms average (${steps} steps) -> ${(stepMs / steps * 120 / 10).toFixed(1)} % of one CPU core at 120 steps/s`);
}
function fmt(t) {
	if (!isFinite(t)) return "-";
	const m = Math.floor(t / 60);
	return `${m}:${(t - m * 60).toFixed(3).padStart(6, "0")}`;
}
export {};
