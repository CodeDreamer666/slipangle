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
/** Drift: how much more sideways pull than the tyres' grip a full drift gives, and the speed it costs (m/s²). */
/** Front wheel lock (rad) at speed v: it shrinks as speed rises. The computer drivers use the same sum. */
const steerLock = (v) => .34 / (1 + v * .045) + .035;
const DRIFT_GAIN = 1.3;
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
	/** 0..1: how far into a drift the car is. While drifting the tyres let go and the car follows a tighter arc than
	*  grip allows, nose turned in by up to about 17 degrees, losing a little speed instead of braking hard. */
	driftAmt = 0;
	driftDir = 0;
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
		const vFwd0 = Math.max(0, this.fwdSpeed);
		const wantDrift = !!inp.drift && vFwd0 > 14 && Math.abs(inp.steer) > .2 && !this.reverse && !this.pitLimiter && this.wheels.some((x) => x.attached && x.contact);
		if (wantDrift && this.driftAmt < .05) this.driftDir = Math.sign(inp.steer);
		const driftOn = wantDrift && Math.sign(inp.steer) === this.driftDir;
		this.driftAmt = driftOn ? Math.min(1, this.driftAmt + dt * 5) : Math.max(0, this.driftAmt - dt * 4);
		if (driftOn) {
			throttle = Math.min(throttle, .5);
			brake = 0;
		} else if (throttle > .05 && brake > .05 && !this.reverse) throttle = 0;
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
		const maxSteer = steerLock(vAbs);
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
			const Fx = sFx / N, Fy = this.dbgNoLat ? 0 : sFy / N * (1 - this.driftAmt);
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
		if (this.driftAmt > 0 && anyContact) this.driftStep(dt, inp, driftOn, maxSteer, up, fwd, right);
		if (this.arcade && anyContact && vAbs > 7 && !this.reverse && this.driftAmt < .02) {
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
	/** Drift: the car's path bends as the steering asks, up to DRIFT_GAIN times what grip alone allows, while the
	*  nose is turned into the bend. Once the keys let go, the nose swings back in line with the path before the
	*  tyres take over again, so the car straightens instead of spinning. */
	driftStep(dt, inp, on, maxSteer, up, fwd, right) {
		const body = this.body, a = this.driftAmt;
		const v = body.getLinearVelocity(), w = body.getAngularVelocity();
		const vUp = Vector3.Dot(v, up);
		const vh = v.subtract(up.scale(vUp));
		const s = vh.length();
		if (s < 3) return;
		const L = CAR.frontZ - CAR.rearZ, vC = Math.max(4, s);
		let sm = 0, sc = 0;
		for (const wh of this.wheels) if (wh.attached && wh.contact) {
			sm += (this.arcade ? ARCADE_MU : SURF_MU)[wh.surface];
			sc++;
		}
		const aGrip = MU0 * this.gripMul * (sc ? sm / sc : 1) * (9.81 + .6 * s * s * CLA / MASS);
		const gain = on ? DRIFT_GAIN : 1;
		const omP = inp.steer * Math.min(maxSteer * vC / L * gain, gain * 1.05 * aGrip / vC) * a;
		const vf = Vector3.Dot(vh, fwd), vr = Vector3.Dot(vh, right);
		const beta = -Math.atan2(vr, Math.max(.5, vf));
		const yawT = omP + 5 * ((on ? this.driftDir * .3 * a : 0) - beta);
		const yaw = Vector3.Dot(w, up);
		body.setAngularVelocity(w.add(up.scale((yawT - yaw) * Math.min(1, dt * 14))));
		const th = omP * dt;
		const c = Math.cos(th), sn = Math.sin(th);
		const fx = vh.x * c + vh.z * sn, fz = -vh.x * sn + vh.z * c;
		const k = Math.max(0, s - 1 * a * dt) / s;
		body.setLinearVelocity(new Vector3(fx * k, 0, fz * k).add(up.scale(vUp)));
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
// src/input.ts
/** Seconds a held steering key takes to reach full lock at low speed, the extra time it takes at 250 km/h and above,
*  the seconds to come back to straight, and the curve that keeps the start of a press gentle. */
const STEER_IN = .12;
const STEER_IN_FAST = .16;
const STEER_OUT = .08;
const STEER_CURVE = 1.4;
/** Seconds W and S must be held together before it counts as a drift instead of braking. */
const BOTH_HOLD = .25;
const ramp = (v, to, dt, tUp, tDown) => to > v ? Math.min(to, v + dt / tUp) : Math.max(to, v - dt / tDown);
var Input = class {
	keys = /* @__PURE__ */ new Set();
	/** Keys held through the on-screen touch buttons, kept apart so a lost keyup can't get stuck. */
	touchKeys = /* @__PURE__ */ new Set();
	kbSteer = 0;
	kbThr = 0;
	kbBrk = 0;
	/** How long W and S (or both triggers) have been held together. */
	bothT = 0;
	padBothT = 0;
	state = {
		throttle: 0,
		brake: 0,
		steer: 0
	};
	usingPad = false;
	/** True while the look-back key (B) or the gamepad's left bumper is held. */
	lookBack = false;
	onPress = null;
	padPrev = [];
	constructor() {
		addEventListener("keydown", (e) => {
			if ([
				"ArrowUp",
				"ArrowDown",
				"ArrowLeft",
				"ArrowRight",
				"Space"
			].includes(e.code)) e.preventDefault();
			if (!this.keys.has(e.code)) this.onPress?.(e.code);
			this.keys.add(e.code);
			this.usingPad = false;
		});
		addEventListener("keyup", (e) => this.keys.delete(e.code));
		addEventListener("blur", () => this.keys.clear());
	}
	k(...codes) {
		return codes.some((c) => this.keys.has(c) || this.touchKeys.has(c));
	}
	/** An on-screen button went down or up: it acts like holding that key. */
	touch(code, down) {
		if (down) {
			if (!this.touchKeys.has(code)) this.onPress?.(code);
			this.touchKeys.add(code);
			this.usingPad = false;
		} else this.touchKeys.delete(code);
	}
	update(dt, speedKmh) {
		const gas = this.k("KeyW", "ArrowUp"), brakeKey = this.k("KeyS", "ArrowDown");
		const left = this.k("KeyA", "ArrowLeft");
		const target = (this.k("KeyD", "ArrowRight") ? 1 : 0) - (left ? 1 : 0);
		const hi = Math.min(1, Math.max(0, speedKmh) / 250);
		const tIn = STEER_IN + STEER_IN_FAST * hi;
		const x = this.kbSteer;
		if (target !== 0 && (x === 0 || Math.sign(target) === Math.sign(x))) this.kbSteer = target * Math.min(1, Math.abs(x) + dt / tIn);
		else {
			const back = Math.max(0, Math.abs(x) - dt / STEER_OUT);
			this.kbSteer = back > 0 || target === 0 ? Math.sign(x) * back : target * Math.min(1, (dt - Math.abs(x) * STEER_OUT) / tIn);
		}
		let steer = Math.sign(this.kbSteer) * Math.pow(Math.abs(this.kbSteer), STEER_CURVE);
		this.kbThr = ramp(this.kbThr, gas ? 1 : 0, dt, .12, .06);
		this.kbBrk = ramp(this.kbBrk, brakeKey ? 1 : 0, dt, .08, .05);
		let thr = this.kbThr, brk = this.kbBrk;
		let driftKey = this.k("Space");
		this.bothT = gas && brakeKey ? this.bothT + dt : 0;
		let bothHeld = this.bothT >= BOTH_HOLD;
		let back = this.k("KeyB");
		const pads = navigator.getGamepads ? navigator.getGamepads() : [];
		for (const p of pads) {
			if (!p || !p.connected) continue;
			const ax = p.axes[0] ?? 0;
			const dz = .08;
			const sx = Math.abs(ax) < dz ? 0 : Math.sign(ax) * ((Math.abs(ax) - dz) / .92);
			const rt = p.buttons[7]?.value ?? 0, lt = p.buttons[6]?.value ?? 0;
			if (p.buttons[5]?.pressed) driftKey = true;
			const a = p.buttons[0]?.pressed ? 1 : 0, x = p.buttons[2]?.pressed ? 1 : 0;
			if (Math.abs(sx) > .02 || rt > .02 || lt > .02 || a || x) this.usingPad = true;
			if (this.usingPad) {
				steer = Math.sign(sx) * Math.pow(Math.abs(sx), 1.6);
				thr = Math.max(thr, rt, a);
				brk = Math.max(brk, lt, x);
				this.padBothT = rt > .5 && lt > .5 ? this.padBothT + dt : 0;
				if (this.padBothT >= .25) bothHeld = true;
			}
			if (p.buttons[4]?.pressed) back = true;
			const map = {
				3: "KeyR",
				9: "Escape",
				1: "KeyC"
			};
			for (const bi of Object.keys(map).map(Number)) {
				const pr = !!p.buttons[bi]?.pressed;
				if (pr && !this.padPrev[bi]) this.onPress?.(map[bi]);
				this.padPrev[bi] = pr;
			}
			break;
		}
		this.lookBack = back;
		this.state.drift = (driftKey || bothHeld) && Math.abs(steer) > .2;
		if (driftKey && !bothHeld && !brakeKey) brk = 0;
		this.state.throttle = thr;
		this.state.brake = brk;
		this.state.steer = Math.max(-1, Math.min(1, steer));
	}
	reset() {
		this.kbSteer = this.kbThr = this.kbBrk = this.bothT = this.padBothT = 0;
		this.keys.clear();
	}
};
// tools/drift-test.ts
const wasm = fs.readFileSync("node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm");
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) });
const scene = new Scene(new NullEngine());
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const ground = new TransformNode("ground", scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -.5, 0), Quaternion.Identity(), new Vector3(2e4, 1, 2e4), scene);
gs.filterMembershipMask = MASK.GROUND;
gb.shape = gs;
const mk = (n) => new Mesh$1(n, scene);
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
const root = mk("car");
const car = new Vehicle(scene, {
	root,
	body: mk("body"),
	nose: mk("nose"),
	frontWing: mk("fw"),
	rearWing: mk("rw"),
	wheels,
	mats: {},
	allMeshes: []
}, { query: () => ({
	i: 0,
	surface: "road",
	lat: 0,
	d: 0
}) }, {
	steering: true,
	abs: true,
	tc: true
});
const pe = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const listeners = {};
globalThis.addEventListener = (t, f) => {
	(listeners[t] ??= []).push(f);
};
Object.defineProperty(globalThis, "navigator", {
	value: { getGamepads: () => [] },
	configurable: true
});
const input = new Input();
const press = (codes) => {
	for (const c of [
		"KeyW",
		"KeyA",
		"KeyS",
		"KeyD"
	]) listeners[codes.includes(c) ? "keydown" : "keyup"]?.forEach((f) => f({
		code: c,
		preventDefault() {}
	}));
};
const ang = (x, z) => Math.atan2(x, z);
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const deg = (r) => (r * 180 / Math.PI).toFixed(0).padStart(4);
let fails = 0;
/** Enter at `kmh`, hold `keys` until the path has turned `turnDeg`, then `after` keys for `settle` s. */
function run(name, kmh, keys, turnDeg, after = ["KeyW"], settle = 1.5) {
	car.reset(new Vector3(0, .03, 0), 0, kmh / 3.6);
	input.reset();
	press([]);
	const inp = {
		throttle: 0,
		brake: 0,
		steer: 0
	};
	for (let k = 0; k < 30; k++) {
		car.preStep(FIXED, inp);
		pe._step(FIXED);
		car.postStep(FIXED);
	}
	press(keys);
	const p0 = root.position.clone();
	let t = 0, turned = 0, prevPath = ang(car.body.getLinearVelocity().x, car.body.getLinearVelocity().z), maxSlip = 0, minKmh = 999;
	let phase = 0, tTurn = -1, vTurn = 0, released = 0, spun = false;
	for (let k = 0; k < 1440; k++) {
		input.update(FIXED, car.speed * 3.6);
		inp.throttle = input.state.throttle;
		inp.brake = input.state.brake;
		inp.steer = input.state.steer;
		inp.drift = input.state.drift;
		car.preStep(FIXED, inp);
		pe._step(FIXED);
		car.postStep(FIXED);
		t += FIXED;
		const v = car.body.getLinearVelocity();
		const path = ang(v.x, v.z);
		turned += wrapA(path - prevPath);
		prevPath = path;
		const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true));
		const slip = wrapA(ang(f.x, f.z) - path);
		if (car.speed > 5) maxSlip = Math.max(maxSlip, Math.abs(slip));
		minKmh = Math.min(minKmh, car.speed * 3.6);
		if (phase === 0 && Math.abs(turned) >= turnDeg * Math.PI / 180) {
			phase = 1;
			tTurn = t;
			vTurn = car.speed * 3.6;
			press(after);
			released = t;
		}
		if (phase === 1 && car.speed > 5 && Math.abs(slip) > 1.2) spun = true;
		if (phase === 1 && t - released > settle) {
			const ok = !spun && (car.speed < 5 || Math.abs(slip) < .1);
			if (!ok) fails++;
			const d = root.position.subtract(p0);
			console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(34)} ${turnDeg} deg turn in ${tTurn.toFixed(2)} s, ${vTurn.toFixed(0)} km/h at the end of it (slowest ${minKmh.toFixed(0)}), widest slip ${deg(maxSlip)} deg, after letting go slip ${deg(slip)} deg${spun ? " SPUN" : ""}, ended ${d.length().toFixed(0)} m away`);
			return {
				tTurn,
				vTurn
			};
		}
		if (t > 10) {
			fails++;
			console.log(`FAIL ${name}: never turned ${turnDeg} deg (turned ${deg(turned)} deg)`);
			return {
				tTurn: 99,
				vTurn: 0
			};
		}
	}
	return {
		tTurn: 99,
		vTurn: 0
	};
}
for (const arcade of [true, false]) {
	car.arcade = arcade;
	console.log(arcade ? "--- player car (arcade)" : "--- computer car (normal)");
	for (const kmh of [
		90,
		140,
		200
	]) {
		const g = run(`${kmh} km/h, grip (W+D)`, kmh, ["KeyW", "KeyD"], 90);
		const b = run(`${kmh} km/h, brake then turn (S+D)`, kmh, ["KeyS", "KeyD"], 90);
		const d = run(`${kmh} km/h, drift (W+S+D)`, kmh, [
			"KeyW",
			"KeyS",
			"KeyD"
		], 90);
		console.log(`     drift is ${(g.tTurn - d.tTurn).toFixed(2)} s quicker through 90 deg than grip, ${(b.tTurn - d.tTurn).toFixed(2)} s than braking`);
	}
	run("140 km/h, drift left then let go of all", 140, [
		"KeyW",
		"KeyS",
		"KeyA"
	], 45, []);
	run("140 km/h, drift then flick the other way", 140, [
		"KeyW",
		"KeyS",
		"KeyD"
	], 45, ["KeyW", "KeyA"], 2);
}
car.arcade = true;
car.reset(new Vector3(0, .03, 0), 0, 120 / 3.6);
input.reset();
press(["KeyW", "KeyS"]);
{
	const inp = {
		throttle: 0,
		brake: 0,
		steer: 0
	};
	let t = 0;
	while (car.speed > 1 && t < 6) {
		input.update(FIXED, car.speed * 3.6);
		inp.throttle = input.state.throttle;
		inp.brake = input.state.brake;
		inp.steer = input.state.steer;
		inp.drift = input.state.drift;
		car.preStep(FIXED, inp);
		pe._step(FIXED);
		car.postStep(FIXED);
		t += FIXED;
	}
	const ok = t < 4;
	if (!ok) fails++;
	console.log(`${ok ? "ok  " : "FAIL"} W+S with no steering brakes from 120 km/h to a stop in ${t.toFixed(2)} s`);
}
console.log(fails ? `${fails} FAILED` : "all drift checks passed");
export {};
