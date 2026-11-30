// Enemy soldiers: animated skinned characters with aim IK, perception, cover & squad-ish behaviour
import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadModel } from './assets.js';
import { buildThirdPersonRifle } from './weapons.js';
import { audio } from './audio.js';
import { Ragdoll } from './ragdoll.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _a = V(), _b = V(), _c = V(), _t = V(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const UP = V(0, 1, 0);

export const DIFFICULTY = {
  recruit:  { name: 'Recruit',  acc: 0.22, dmg: 7,  react: 1.1, hp: 80,  awareness: 0.7 },
  regular:  { name: 'Regular',  acc: 0.32, dmg: 10, react: 0.8, hp: 100, awareness: 1.0 },
  hardened: { name: 'Hardened', acc: 0.42, dmg: 14, react: 0.6, hp: 110, awareness: 1.3 },
  veteran:  { name: 'Veteran',  acc: 0.55, dmg: 20, react: 0.4, hp: 120, awareness: 1.6 },
};

function bone(root, name) { return root.getObjectByName('mixamorig' + name) || root.getObjectByName('mixamorig:' + name); }

// rotate a bone so that the world vector `from` maps to `to`
function rotateBoneWorld(b, from, to) {
  _q.setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
  b.getWorldQuaternion(_q2);
  b.parent.getWorldQuaternion(_q3);
  b.quaternion.copy(_q3.invert().multiply(_q.multiply(_q2)));
  b.updateMatrixWorld(true);
}

function twoBoneIK(upper, lower, end, target, pole) {
  const a = upper.getWorldPosition(V()), b = lower.getWorldPosition(V()), c = end.getWorldPosition(V());
  const lab = a.distanceTo(b), lbc = b.distanceTo(c);
  const at = target.clone().sub(a); let lat = at.length();
  lat = Math.min(lat, lab + lbc - 0.002); at.normalize();
  const cosA = THREE.MathUtils.clamp((lab * lab + lat * lat - lbc * lbc) / (2 * lab * lat), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
  const pd = pole.clone().sub(a); pd.addScaledVector(at, -pd.dot(at)).normalize();
  const elbow = a.clone().addScaledVector(at, lab * cosA).addScaledVector(pd, lab * sinA);
  rotateBoneWorld(upper, b.clone().sub(a), elbow.clone().sub(a));
  const c2 = end.getWorldPosition(V()), b2 = lower.getWorldPosition(V());
  rotateBoneWorld(lower, c2.clone().sub(b2), target.clone().sub(b2));
}

// closest distance between ray (o,d) and segment (p,q); returns [dist, tRay]
function raySeg(o, d, p, q) {
  const u = d, v = _c.subVectors(q, p), w = _t.subVectors(o, p);
  const a = 1, b = u.dot(v), c = v.dot(v), dd = u.dot(w), e = v.dot(w);
  const D = a * c - b * b; let sc, tc;
  if (D < 1e-8) { sc = 0; tc = b > c ? dd / b : e / c; } else { sc = (b * e - c * dd) / D; tc = (a * e - b * dd) / D; }
  tc = THREE.MathUtils.clamp(tc, 0, 1);
  sc = Math.max(0, u.dot(_a.copy(p).addScaledVector(v, tc).sub(o)));
  const pr = _a.copy(o).addScaledVector(u, sc), ps = _b.copy(p).addScaledVector(v, tc);
  return [pr.distanceTo(ps), sc];
}

// Rotate a bone about a world-space axis (keeps the rest of its pose)
function twistWorld(b, axis, angle) {
  if (!b || !angle) return;
  _q.setFromAxisAngle(axis, angle);
  b.getWorldQuaternion(_q2); b.parent.getWorldQuaternion(_q3);
  b.quaternion.copy(_q3.invert().multiply(_q.multiply(_q2)));
  b.updateMatrixWorld(true);
}

// Re-skin the soldier's tan armour plates into a 3-colour camouflage (per-mission palette) while
// keeping all the baked shading detail of the original texture. Black under-suit becomes dark fabric.
const CAMO = {
  woodland: [0x3d4530, 0x5c6644, 0x2a2b22, 0x23261f],
  desert:   [0xa08a62, 0xc4ad82, 0x7a6448, 0x4a4234],
  urban:    [0x454a4d, 0x5d6266, 0x2b2e31, 0x222527],
  night:    [0x2b2f33, 0x3a3f44, 0x1d2023, 0x191b1d],
  civilian: [0x6e6253, 0x8b7d69, 0x4f463b, 0x3a3631],
};
export function camoFor(tint) {
  if (typeof tint === 'string' && CAMO[tint]) return tint;
  const c = new THREE.Color(tint ?? 0x6d7461), hsl = {}; c.getHSL(hsl);
  if (hsl.l < 0.36) return 'night';
  if (hsl.s < 0.08) return 'urban';
  if (hsl.h > 0.08 && hsl.h < 0.16 && hsl.l > 0.5) return 'desert';
  return 'woodland';
}
const camoMats = new Map();
function camoMaterial(src, scheme, scale) {
  const key = src.uuid + scheme;
  if (camoMats.has(key)) return camoMats.get(key);
  const m = src.clone();
  m.color.set(0xffffff); m.roughness = 0.82; m.metalness = 0.0;
  const P = CAMO[scheme].map(c => new THREE.Color(c));
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { camoA: { value: P[0] }, camoB: { value: P[1] }, camoC: { value: P[2] }, suit: { value: P[3] }, camoScale: { value: scale } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamoP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vCamoP; uniform vec3 camoA, camoB, camoC, suit; uniform float camoScale;
      float ch3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float cn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(ch3(i), ch3(i + vec3(1,0,0)), f.x), mix(ch3(i + vec3(0,1,0)), ch3(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(ch3(i + vec3(0,0,1)), ch3(i + vec3(1,0,1)), f.x), mix(ch3(i + vec3(0,1,1)), ch3(i + vec3(1,1,1)), f.x), f.y), f.z); }
      float cfbm(vec3 p){ return cn3(p) * 0.6 + cn3(p * 2.1 + 3.7) * 0.3 + cn3(p * 4.3 + 9.1) * 0.1; }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 t = diffuseColor.rgb;
        float lum = dot(t, vec3(0.2126, 0.7152, 0.0722));
        float plate = smoothstep(0.015, 0.06, t.r - t.b) * smoothstep(0.03, 0.09, lum);
        vec3 q = vCamoP * camoScale;
        float n1 = cfbm(q), n2 = cfbm(q * 1.6 + 11.0);
        vec3 camo = mix(camoA, camoB, smoothstep(0.47, 0.53, n1));
        camo = mix(camo, camoC, smoothstep(0.56, 0.6, n2));
        float shade = clamp(lum / 0.36, 0.4, 1.1);
        vec3 fabric = suit * clamp(lum / 0.04, 0.5, 1.6);
        diffuseColor.rgb = mix(fabric, camo * shade, plate);
      }`);
  };
  m.customProgramCacheKey = () => 'camo-' + scheme;
  camoMats.set(key, m);
  return m;
}

const templates = {};
// Three soldier models share the Mixamo skeleton: the armoured "Soldier" (camo re-skinned per mission),
// the "swat" operator (fabric re-dyed per mission) for enemies, and the ACU "tactical" rifleman for the squad.
const ANIM_FILE = { Soldier: 'anim/soldier_anims.bin', tactical: 'anim/tactical_anims.bin', swat: 'anim/swat_anims.bin' };

// ---- Mixamo rifle animations (retargeted offline onto the soldier rig, see tools/retarget/) ----
// Each clip is split into a lower-body (hips + legs) and an upper-body layer so the soldier can
// walk with his legs while his arms aim, reload or flinch.
const LOWER = /Hips|UpLeg|Leg$|Foot|ToeBase/;
const clipCache = {};
function loadRifleClips(key = 'Soldier') {
  if (key in clipCache) return clipCache[key];
  clipCache[key] = false;
  const b64 = window.__A?.[ANIM_FILE[key] || ANIM_FILE.Soldier]; if (!b64) return false;
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const jl = new DataView(bin.buffer).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(bin.subarray(4, 4 + jl)));
  let off = 4 + jl; if (off % 2) off++;
  const I = new Int16Array(bin.buffer, off, (bin.byteLength - off) >> 1);
  const rifleClips = clipCache[key] = { hips: {} };
  for (const c of meta.clips) {
    const times = Float32Array.from({ length: c.frames }, (_, i) => i / c.fps), dur = (c.frames - 1) / c.fps;
    const up = [], lo = [];
    for (const [n, o, k] of c.bones) {
      const cnt = k ? 1 : c.frames, vals = new Float32Array(cnt * 4);
      for (let i = 0; i < cnt * 4; i++) vals[i] = I[o + i] / 32767;
      const tr = new THREE.QuaternionKeyframeTrack(n + '.quaternion', k ? [0] : times, vals);
      (LOWER.test(n) ? lo : up).push(tr);
      if (n === 'mixamorigHips') rifleClips.hips[c.name] = tr.createInterpolant();
    }
    const hp = new Float32Array(c.frames * 3); const hs = meta.hipScale || 100; for (let i = 0; i < hp.length; i++) hp[i] = I[c.hip + i] / hs;
    lo.push(new THREE.VectorKeyframeTrack('mixamorigHips.position', times, hp));
    rifleClips['U_' + c.name] = new THREE.AnimationClip('U_' + c.name, dur, up);
    rifleClips['L_' + c.name] = new THREE.AnimationClip('L_' + c.name, dur, lo);
  }
  return rifleClips;
}
const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), ZERO = new THREE.Vector3();
export async function loadSoldier() {
  for (const k of ['Soldier', 'tactical', 'swat']) if (!templates[k]) { try { templates[k] = await loadModel(k); } catch (e) { console.warn('soldier model', k, e); } }
  return templates.Soldier;
}
// the Sketchfab rifleman ships with metallic factors on his fabric; make cloth read as cloth
const clothMats = new Map();
function clothMaterial(src) {
  if (clothMats.has(src)) return clothMats.get(src);
  const m = src.clone(); const glass = /eyewear/i.test(src.name);
  m.metalness = glass ? 0.5 : 0; m.roughness = glass ? 0.25 : 0.88; m.envMapIntensity = 0.8; if (!glass) { m.roughnessMap = null; m.metalnessMap = null; m.color.setScalar(0.8); }
  clothMats.set(src, m); return m;
}
// SWAT operator: the blue BDU fabric is re-dyed with the mission's camouflage; vest, gear and skin keep their texture.
const dyeMats = new Map();
export function dyeMaterial(src, scheme, clip = null) {
  const key = src.uuid + scheme + (clip ? 'c' : '');
  if (dyeMats.has(key)) return dyeMats.get(key);
  const m = src.clone(); m.color.set(0xffffff); if (clip) m.clippingPlanes = [clip];
  const P = CAMO[scheme].map(c => new THREE.Color(c));
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { camoA: { value: P[0] }, camoB: { value: P[1] }, camoC: { value: P[2] } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCamoP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCamoP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vCamoP; uniform vec3 camoA, camoB, camoC;
      float ch3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float cn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(ch3(i), ch3(i + vec3(1,0,0)), f.x), mix(ch3(i + vec3(0,1,0)), ch3(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(ch3(i + vec3(0,0,1)), ch3(i + vec3(1,0,1)), f.x), mix(ch3(i + vec3(0,1,1)), ch3(i + vec3(1,1,1)), f.x), f.y), f.z); }
      float cfbm(vec3 p){ return cn3(p) * 0.6 + cn3(p * 2.1 + 3.7) * 0.3 + cn3(p * 4.3 + 9.1) * 0.1; }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 t = diffuseColor.rgb;
        float blue = smoothstep(0.015, 0.06, t.b - t.r) * smoothstep(0.02, 0.06, t.b);
        vec3 q = vCamoP * 0.09;
        float n1 = cfbm(q), n2 = cfbm(q * 1.6 + 11.0);
        vec3 camo = mix(camoA, camoB, smoothstep(0.47, 0.53, n1));
        camo = mix(camo, camoC, smoothstep(0.56, 0.6, n2));
        float lum = dot(t, vec3(0.2126, 0.7152, 0.0722));
        diffuseColor.rgb = mix(t, camo * clamp(lum / 0.22, 0.35, 1.2), blue);
      }`);
  };
  m.customProgramCacheKey = () => 'dye-' + scheme;
  dyeMats.set(key, m);
  return m;
}

export class Enemy {
  constructor(mgr, opts) {
    this.mgr = mgr; this.G = mgr.G;
    this.pos = opts.pos.clone(); this.yaw = opts.yaw ?? Math.random() * 6.28; this.bodyYaw = this.yaw;
    this.vel = V();
    const D = this.G.diff;
    this.hp = opts.hp ?? D.hp; this.alive = true;
    this.state = opts.state || 'idle'; // idle, patrol, alert, combat, dead
    this.patrol = opts.patrol || null; this.patrolIdx = 0;
    this.awareness = 0; this.lastSeen = null; this.lastSeenT = -99; this.seesPlayer = false;
    this.fireCd = Math.random(); this.burst = 0; this.react = 0; this.thinkT = Math.random() * 0.3;
    this.path = null; this.pathIdx = 0; this.repathT = 0; this.moveTarget = null;
    this.strafe = Math.random() < 0.5 ? -1 : 1; this.strafeT = 0;
    this.grenadeCd = 10 + Math.random() * 15; this.stun = 0;
    this.mag = 30; this.reloadT = 0; this.role = 'rifle'; this.flankT = 0; this.suppressT = 0;
    this.friendly = !!opts.friendly; this.hostage = !!opts.hostage; this.follow = false;
    this.zone = opts.zone || null; this.tag = opts.tag || null; this.name = opts.name || null; this.route = opts.route || null; this.routeIdx = 0;
    this.aimPitch = 0; this.aimBlend = 0; this.deathT = 0;
    this.speedMul = opts.speed || 1;
    this.holdPosition = !!opts.hold;
    this.build(opts);
  }

  build(opts) {
    const kind = this.kind = opts.model && templates[opts.model] ? opts.model
      : this.hostage ? 'Soldier' : this.friendly ? (templates.tactical ? 'tactical' : 'Soldier') : this.mgr.pickEnemyModel();
    const src = templates[kind];
    const m = this.model = SkeletonUtils.clone(src.scene);
    const scheme = this.hostage ? 'civilian' : camoFor(opts.tint);
    m.traverse(o => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
        if (kind === 'tactical') { o.material = clothMaterial(o.material); return; }
        if (kind === 'swat') { o.material = dyeMaterial(o.material, scheme); return; }
        if (o.name.includes('visor')) { o.material = o.material.clone(); o.material.color.set(this.friendly ? 0x334455 : 0x0c0d0e); o.material.roughness = 0.12; o.material.metalness = 0.9; }
        else {
          o.geometry.computeBoundingBox?.();
          const hgt = o.geometry.boundingBox ? o.geometry.boundingBox.max.y - o.geometry.boundingBox.min.y : 1.8;
          o.material = camoMaterial(o.material, scheme, 9 / Math.max(0.5, hgt));
        }
      }
    });
    this.G.scene.add(m);
    this.mixer = new THREE.AnimationMixer(m);
    this.actions = {};
    for (const clip of src.animations) this.actions[clip.name] = this.mixer.clipAction(clip);
    const RC = this.RC = !this.hostage && loadRifleClips(kind);
    this.rig = !!RC;
    if (this.rig) {
      this.acts = {};
      for (const k in RC) { if (k === 'hips') continue; const a = this.mixer.clipAction(RC[k]); a.enabled = true; a.setEffectiveWeight(0); a.play(); this.acts[k] = a; }
      const t0 = Math.random() * 9; this.acts.U_RIdle.time = this.acts.L_RIdle.time = t0;
      this.acts.U_Fire.time = Math.random() * 3;
      this.lw = { RIdle: 1, RWalk: 0, RRun: 0, Crouch: 0 };
      this.uw = { RIdle: 1, RWalk: 0, RRun: 0, Crouch: 0, Fire: 0, Reload: 0, Hit: 0 };
      this.acts.L_RIdle.setEffectiveWeight(1); this.acts.U_RIdle.setEffectiveWeight(1);
    } else {
      for (const k of ['Idle', 'Walk', 'Run']) { const a = this.actions[k]; a.enabled = true; a.setEffectiveWeight(k === 'Idle' ? 1 : 0); a.play(); }
      this.actions.Idle.time = Math.random() * 3;
    }
    this.weights = { Idle: 1, Walk: 0, Run: 0 };
    this.b = {};
    for (const n of ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftUpLeg', 'LeftFoot', 'RightUpLeg', 'RightFoot']) this.b[n] = bone(m, n);
    if (!this.hostage) {
      this.rifle = this.mgr.rifleTemplate.clone(true); this.G.scene.add(this.rifle);
      this.muzzle = this.rifle.getObjectByName('muzzle') || this.rifle.children.find(c => c.userData.isMuzzle);
    }
    this.syncModel(0);
  }

  get eye() { return _t.set(this.pos.x, this.pos.y + (this.crouched ? 1.1 : 1.62), this.pos.z); }
  headPos(out = V()) { return this.b.Head ? this.b.Head.getWorldPosition(out).add(V(0, 0.09, 0)) : out.copy(this.pos).add(V(0, 1.7, 0)); }

  setAnim(dt, speed) {
    if (this.rig) return this.setRigAnim(dt, speed);
    const target = this.alive ? (speed > 3.5 ? 'Run' : speed > 0.3 ? 'Walk' : 'Idle') : 'Idle';
    for (const k of ['Idle', 'Walk', 'Run']) {
      this.weights[k] += ((k === target ? 1 : 0) - this.weights[k]) * Math.min(1, dt * 6);
      this.actions[k].setEffectiveWeight(this.weights[k]);
    }
    const dir = this.backpedal ? -1 : 1;
    this.actions.Walk.timeScale = dir * Math.max(0.6, speed / 1.5);
    this.actions.Run.timeScale = dir * Math.max(0.7, speed / 5.0);
  }

  setRigAnim(dt, speed) {
    const loco = !this.alive ? 'RIdle' : speed > 3.5 ? 'RRun' : speed > 0.3 ? 'RWalk' : (this.crouched ? 'Crouch' : 'RIdle');
    const k = Math.min(1, dt * 6);
    for (const n in this.lw) { this.lw[n] += ((n === loco ? 1 : 0) - this.lw[n]) * k; this.acts['L_' + n].setEffectiveWeight(this.lw[n]); }
    const reloading = this.reloadT > 0;
    if (reloading && !this._rl) { const a = this.acts.U_Reload; a.time = 0; a.timeScale = a.getClip().duration / Math.max(0.8, this.reloadT); }
    this._rl = reloading;
    if (this.flinch > 0.2 && !this._hit) this.acts.U_Hit.time = 0.12;
    this._hit = this.flinch > 0.2;
    const special = reloading ? 'Reload' : this.flinch > 0.05 ? 'Hit' : (this.aimBlend > 0.5 && speed < 3.5) ? 'Fire' : null;
    for (const n in this.uw) {
      const want = special ? (n === special ? 1 : 0) : (n === loco ? 1 : 0);
      this.uw[n] += (want - this.uw[n]) * Math.min(1, dt * (n === 'Hit' ? 16 : 8));
      this.acts['U_' + n].setEffectiveWeight(this.uw[n]);
    }
    const dir = this.backpedal ? -1 : 1;
    this.acts.L_RWalk.timeScale = this.acts.U_RWalk.timeScale = dir * Math.max(0.6, speed / 1.6);
    this.acts.L_RRun.timeScale = this.acts.U_RRun.timeScale = dir * Math.max(0.7, speed / 5.2);
  }

  // The upper-body layer was authored on top of its own hip rotation. When the legs play a different
  // clip, re-aim the spine so the torso keeps the orientation the upper clip intended.
  fixUpperBody() {
    const H = this.RC.hips; let x = 0, y = 0, z = 0, w = 0, tw = 0;
    for (const n in this.uw) {
      const wt = this.uw[n]; if (wt < 0.01 || !H[n]) continue;
      const r = H[n].evaluate(this.acts['U_' + n].time);
      const sgn = tw > 0 && (x * r[0] + y * r[1] + z * r[2] + w * r[3]) < 0 ? -wt : wt;
      x += r[0] * sgn; y += r[1] * sgn; z += r[2] * sgn; w += r[3] * sgn; tw += wt;
    }
    if (!tw || !this.b.Spine) return;
    _q.set(x, y, z, w).normalize();
    _q2.copy(this.b.Hips.quaternion).invert().multiply(_q);
    this.b.Spine.quaternion.premultiply(_q2);
    this.b.Hips.updateMatrixWorld(true);
  }

  // rifle rides in the right hand; it points at the support hand, or follows the right hand while reloading
  placeRifleInHands() {
    const hR = this.b.RightHand.getWorldPosition(_a), hL = this.b.LeftHand.getWorldPosition(_b);
    const dir = _c.subVectors(hL, hR); const len = dir.length(); dir.multiplyScalar(1 / Math.max(1e-4, len));
    this.b.RightHand.getWorldQuaternion(_q4);
    _m4.lookAt(ZERO, dir, UP); const qAim = _q.setFromRotationMatrix(_m4);
    const rel = (this.uw.Reload || 0) + (this.uw.Hit || 0) * 0.5;
    if (rel < 0.25 && len > 0.12 && len < 0.7) {
      const off = _q2.copy(_q4).invert().multiply(qAim);
      if (!this._rOff) this._rOff = off.clone(); else this._rOff.slerp(off, 0.1);
    }
    let q = qAim;
    if (this._rOff && (rel > 0.02 || len < 0.12 || len > 0.7)) {
      _q3.copy(_q4).multiply(this._rOff);
      q = rel >= 0.99 || len < 0.12 || len > 0.7 ? _q3 : qAim.clone().slerp(_q3, Math.min(1, rel));
    }
    this.rifle.quaternion.copy(q);
    const fwd = _t.set(0, 0, -1).applyQuaternion(q);
    this.rifle.position.copy(hR).addScaledVector(fwd, 0.06);
    this.rifle.updateMatrixWorld(true);
  }

  syncModel(dt) {
    const m = this.model;
    m.position.copy(this.pos);
    let d = this.yaw - this.bodyYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.bodyYaw += d * Math.min(1, dt * 8);
    m.rotation.set(0, this.bodyYaw, 0);
    if (!this.alive) { this.updateDeath(dt); return; }
    // animation LOD: distant soldiers animate at ~10 Hz
    if (this.G.player.pos.distanceToSquared(this.pos) > 2000 && !this.hostage) {
      this._sacc = (this._sacc || 0) + dt;
      if (this._sacc < 0.1 && this._lastSync) {
        if (this.rifle) this.rifle.position.add(_a.subVectors(this.pos, this._lastSync));
        this._lastSync.copy(this.pos); m.updateMatrixWorld(true); return;
      }
      dt = this._sacc; this._sacc = 0;
    }
    (this._lastSync ||= V()).copy(this.pos);
    this.mixer.update(dt);
    if (this.rig) this.fixUpperBody();
    m.updateMatrixWorld(true);
    // lower body turns toward the direction of travel; upper body keeps facing the aim direction
    {
      const hs = Math.hypot(this.vel.x, this.vel.z); let want = 0;
      if (hs > 0.3) {
        let d = Math.atan2(-this.vel.x, -this.vel.z) - this.bodyYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        this.backpedal = Math.abs(d) > 1.9;
        if (this.backpedal) d = Math.atan2(Math.sin(d + Math.PI), Math.cos(d + Math.PI));
        want = THREE.MathUtils.clamp(d, -1.3, 1.3);
      } else this.backpedal = false;
      this.legYaw = (this.legYaw || 0) + (want - (this.legYaw || 0)) * Math.min(1, dt * 8);
      if (Math.abs(this.legYaw) > 0.01 && this.b.Hips && this.b.Spine) {
        twistWorld(this.b.Hips, UP, this.legYaw);
        twistWorld(this.b.Spine, UP, -this.legYaw * 0.6);
        twistWorld(this.b.Spine1, UP, -this.legYaw * 0.4);
      }
    }
    if (this.hostage) return;
    // ---- aim pose: twist spine toward aim, place rifle, IK both arms ----
    const aim = this.aimBlend;
    const fwd = V(-Math.sin(this.bodyYaw), 0, -Math.cos(this.bodyYaw));
    const right = V(Math.cos(this.bodyYaw), 0, -Math.sin(this.bodyYaw));
    if (this.b.Spine2) {
      const sp = this.b.Spine1; // lean forward slightly & pitch to aim
      _q.setFromAxisAngle(right, -this.aimPitch * 0.5 * aim + 0.05);
      sp.getWorldQuaternion(_q2); sp.parent.getWorldQuaternion(_q3);
      sp.quaternion.copy(_q3.invert().multiply(_q.multiply(_q2))); sp.updateMatrixWorld(true);
    }
    if (this.rig) {
      this.placeRifleInHands();
      if (this.b.Head) {
        _q.setFromAxisAngle(right, -this.aimPitch * 0.3 * aim);
        const h = this.b.Head; h.getWorldQuaternion(_q2); h.parent.getWorldQuaternion(_q3);
        h.quaternion.copy(_q3.invert().multiply(_q.multiply(_q2))); h.updateMatrixWorld(true);
      }
      return;
    }
    const sh = this.b.RightArm.getWorldPosition(V());
    const aimDir = fwd.clone().multiplyScalar(Math.cos(this.aimPitch)).add(V(0, Math.sin(this.aimPitch), 0)).normalize();
    // lowered (patrol) vs raised (combat)
    const low = 1 - aim;
    const gripPos = sh.clone().addScaledVector(aimDir, 0.22 + 0.02 * low).addScaledVector(right, -0.06 - 0.05 * low).add(V(0, -0.1 - 0.18 * low, 0));
    const rifleDir = aimDir.clone().lerp(fwd.clone().add(V(0, -0.5, 0)).addScaledVector(right, -0.4).normalize(), low * 0.8).normalize();
    this.rifle.position.copy(gripPos);
    this.rifle.quaternion.setFromUnitVectors(V(0, 0, -1), rifleDir);
    // roll so the rifle is upright
    this.rifle.updateMatrixWorld(true);
    const handR = gripPos.clone().add(V(0, -0.03, 0));
    const handL = gripPos.clone().addScaledVector(rifleDir, 0.36).add(V(0, -0.0, 0));
    twoBoneIK(this.b.RightArm, this.b.RightForeArm, this.b.RightHand, handR, sh.clone().addScaledVector(right, 0.6).add(V(0, -0.8, 0)).addScaledVector(fwd, -0.2));
    const shL = this.b.LeftArm.getWorldPosition(V());
    twoBoneIK(this.b.LeftArm, this.b.LeftForeArm, this.b.LeftHand, handL, shL.clone().addScaledVector(right, -0.5).add(V(0, -0.9, 0)));
    // head looks along aim
    if (this.b.Head) {
      _q.setFromAxisAngle(right, -this.aimPitch * 0.4 * aim);
      const h = this.b.Head; h.getWorldQuaternion(_q2); h.parent.getWorldQuaternion(_q3);
      h.quaternion.copy(_q3.invert().multiply(_q.multiply(_q2))); h.updateMatrixWorld(true);
    }
  }

  // ---------------- hit testing ----------------
  raycast(o, d, maxDist) {
    if (!this.alive) return null;
    // broad phase
    const c = this.pos.clone().add(V(0, 1, 0));
    const [bd] = raySeg(o, d, c.clone().add(V(0, -1, 0)), c.clone().add(V(0, 0.9, 0)));
    if (bd > 0.8) return null;
    let best = null;
    const test = (p, q, r, part) => {
      const [dist, t] = raySeg(o, d, p, q);
      if (dist < r && t < maxDist && (!best || t < best.t)) best = { t, part };
    };
    const head = this.headPos(V());
    test(head, head.clone().add(V(0, 0.02, 0)), 0.14, 'head');
    const hips = this.b.Hips.getWorldPosition(V()), neck = this.b.Neck.getWorldPosition(V());
    test(hips, neck, 0.2, 'body');
    test(this.b.LeftUpLeg.getWorldPosition(V()), this.b.LeftFoot.getWorldPosition(V()), 0.11, 'leg');
    test(this.b.RightUpLeg.getWorldPosition(V()), this.b.RightFoot.getWorldPosition(V()), 0.11, 'leg');
    test(this.b.RightArm.getWorldPosition(V()), this.b.RightHand.getWorldPosition(V()), 0.08, 'arm');
    test(this.b.LeftArm.getWorldPosition(V()), this.b.LeftHand.getWorldPosition(V()), 0.08, 'arm');
    if (!best) return null;
    return { enemy: this, dist: best.t, part: best.part, point: o.clone().addScaledVector(d, best.t) };
  }

  takeDamage(dmg, dir, hit = null) {
    if (!this.alive) return false;
    this.hp -= dmg;
    // getting shot = instant awareness
    this.awareness = 1; this.lastSeen = this.G.player.pos.clone(); this.lastSeenT = this.G.time;
    if (this.state !== 'combat') { this.state = 'combat'; this.react = 0.25; }
    this.flinch = 0.25;
    if (this.hp <= 0) { this.die(dir, hit); return true; }
    return false;
  }

  // hit = { point, force (m/s), explosion: bool }
  die(dir, hit = null) {
    this.alive = false; this.state = 'dead'; this.deathT = 0;
    try { this.mgr.onDeath?.(this); } catch (e) { console.warn(e); }
    const mate = this.mgr.list.find(o => o !== this && o.alive && !o.hostage && o.pos.distanceTo(this.pos) < 18); if (mate && Math.random() < 0.6) setTimeout(() => this.mgr.shout(mate, 'down'), 500);
    const d = dir ? dir.clone().normalize() : V(-Math.sin(this.bodyYaw), 0, -Math.cos(this.bodyYaw)).negate();
    this.deathFall = V(d.x, 0, d.z).normalize();
    try {
      this.model.updateMatrixWorld(true);
      this.ragdoll = new Ragdoll(this.model, this.G.world);
      // carry the body's running momentum, then apply the killing blow
      this.ragdoll.push(null, V(this.vel.x, 0, this.vel.z), 1);
      const force = hit?.force ?? 3.5;
      if (hit?.explosion) {
        this.ragdoll.push(null, d.clone().multiplyScalar(force * 0.8).add(V(0, force * 0.35, 0)), 1);
        this.ragdoll.push('chest', V((Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3), 0.2);
      } else {
        const j = hit?.point ? this.ragdoll.nearestJoint(hit.point) : 'chest';
        this.ragdoll.push(j, d.clone().multiplyScalar(force * 1.6), 0.18);
        // legs buckle
        this.ragdoll.push('lKnee', V(0, 0, 0).addScaledVector(d, 0.8), 0); this.ragdoll.push('rKnee', V(0, 0, 0).addScaledVector(d, 0.8), 0);
      }
    } catch (e) { console.warn('ragdoll failed', e); this.ragdoll = null; }
    if (this.rifle) { this.rifleVel = V(this.deathFall.x * 1.5 + (Math.random() - 0.5), 1.8, this.deathFall.z * 1.5 + (Math.random() - 0.5)); this.rifleSpin = V(Math.random() * 6, Math.random() * 6, 0); }
  }

  updateDeath(dt) {
    this.deathT += dt;
    if (this.ragdoll) {
      this.ragdoll.update(dt);
      // blood pool spreads under the body once it settles
      if (!this.pooled && this.deathT > 0.9 && this.G.effects.bloodPool) {
        this.pooled = true; const c = this.ragdoll.center();
        this.G.effects.bloodPool(V(c.x, this.groundY ?? 0, c.z));
      }
    } else {
      const t = Math.min(1, this.deathT / 0.6), e = t * t, m = this.model;
      const axis = V(-this.deathFall.z, 0, this.deathFall.x); if (axis.lengthSq() < 0.01) axis.set(1, 0, 0);
      m.quaternion.setFromAxisAngle(axis.normalize(), e * Math.PI / 2 * 0.98);
      m.quaternion.multiply(_q.setFromEuler(new THREE.Euler(0, this.bodyYaw, 0)));
      m.updateMatrixWorld(true);
    }
    if (this.rifle && this.rifleVel) {
      this.rifleVel.y -= 9.8 * dt; this.rifle.position.addScaledVector(this.rifleVel, dt);
      this.rifle.rotation.x += this.rifleSpin.x * dt; this.rifle.rotation.z += this.rifleSpin.y * dt;
      if (this.rifle.position.y < (this.groundY ?? 0) + 0.05) { this.rifle.position.y = (this.groundY ?? 0) + 0.05; this.rifleVel = null; this.rifle.rotation.set(0, this.rifle.rotation.y, Math.PI / 2); }
    }
  }

  // ---------------- AI ----------------
  update(dt) {
    if (!this.alive) { this.syncModel(dt); return; }
    const G = this.G, P = G.player, D = G.diff;
    this.stun = Math.max(0, this.stun - dt); this.flinch = Math.max(0, (this.flinch || 0) - dt);
    let desiredSpeed = 0, moveDir = null, wantAim = this.state === 'combat' || this.state === 'alert' ? 1 : 0;
    this._lock = false; // set when the body is turned toward a target this frame (aim takes priority over walking direction)
    this.groundY = 0;

    if (this.hostage) { this.updateHostage(dt); return; }
    if (this.friendly) { this.updateAlly(dt); return; }

    // perception (throttled)
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.15 + Math.random() * 0.1;
      this.perceive(0.2);
    }
    if (this.stun > 0) { wantAim = 0; desiredSpeed = 0; }
    else if (this.state === 'idle' || this.state === 'patrol') {
      if (this.patrol && this.patrol.length) {
        const tgt = this.patrol[this.patrolIdx];
        if (this.pos.distanceTo(tgt) < 0.8) { this.patrolIdx = (this.patrolIdx + 1) % this.patrol.length; this.waitT = 2 + Math.random() * 3; }
        if ((this.waitT -= dt) <= 0) { moveDir = this.steer(tgt); desiredSpeed = 1.4; }
      } else {
        this.idleLookT = (this.idleLookT || 0) - dt;
        if (this.idleLookT <= 0) { this.idleLookT = 3 + Math.random() * 4; this.yawTarget = this.yaw + (Math.random() - 0.5) * 2; }
        if (this.yawTarget !== undefined) this.yaw += (this.yawTarget - this.yaw) * Math.min(1, dt * 1.5);
      }
    } else if (this.state === 'alert') {
      // investigate a noise / last known position
      const tgt = this.investigate;
      if (tgt && this.pos.distanceTo(tgt) > 2 && !this.holdPosition) { moveDir = this.followPath(tgt, dt); desiredSpeed = 3.0; }
      else { this.alertT = (this.alertT || 6) - dt; this.yaw += Math.sin(G.time * 0.8 + this.pos.x) * dt * 0.8; if (this.alertT <= 0) { this.state = 'patrol'; this.alertT = 6; } }
    } else if (this.state === 'combat') {
      const pEye = P.eyePos(V()), dist = this.pos.distanceTo(P.pos);
      if (this.seesPlayer) {
        // face & aim at player
        this.aimAt(P.pos, dt, 10);
        const dy = pEye.y - 0.25 - (this.pos.y + 1.45);
        this.aimPitch = Math.atan2(dy, Math.hypot(P.pos.x - this.pos.x, P.pos.z - this.pos.z));
        // move: strafe / advance / hold
        this.strafeT -= dt;
        if (this.strafeT <= 0) { this.strafeT = 1.5 + Math.random() * 2.5; this.strafe = Math.random() < 0.3 ? 0 : (Math.random() < 0.5 ? -1 : 1); this.advance = dist > 28 ? 1 : dist < 7 ? -1 : (Math.random() < 0.3 ? 1 : 0); }
        if (!this.holdPosition && this.flinch <= 0) {
          const f = V(P.pos.x - this.pos.x, 0, P.pos.z - this.pos.z).normalize(), r = V(-f.z, 0, f.x);
          const md = r.multiplyScalar(this.strafe).addScaledVector(f, this.advance * 0.8);
          if (md.lengthSq() > 0.01) {
            md.normalize();
            // don't walk off into walls
            const probe = this.pos.clone().addScaledVector(md, 1.2); const [cx, cz] = G.world.navCell(probe);
            if (G.world.navFree(cx, cz)) { moveDir = md; desiredSpeed = 1.6; }
          }
        }
        this.crouched = this.preferCrouch && !moveDir;
        // shoot
        this.react -= dt;
        if (this.reloadT > 0) {
          this.reloadT -= dt; if (this.reloadT <= 0) this.mag = 30;
          if (!this.coverTarget && !this.holdPosition && !this._relCover) { this._relCover = true; this.pickCover(P.pos); }
        } else { this._relCover = false; if (this.react <= 0) this.shootLogic(dt, dist); }
        // the player is reloading or exposed nearby: push
        if (P.reloading && dist < 22 && dist > 5 && !this.holdPosition && this.reloadT <= 0) { this.advance = 1; if (!this._pushCalled) { this._pushCalled = true; this.mgr.shout(this, 'push'); } } else if (!P.reloading) this._pushCalled = false;
        // occasionally relocate to cover when hurt
        if (this.hp < D.hp * 0.45 && !this.coverTarget && !this.holdPosition) this.pickCover(P.pos);
      } else {
        this.crouched = false;
        const since = G.time - this.lastSeenT;
        // grenade on a camping player
        this.grenadeCd -= dt;
        if (this.grenadeCd <= 0 && since > 2 && since < 8 && this.lastSeen && this.pos.distanceTo(this.lastSeen) < 25 && this.pos.distanceTo(this.lastSeen) > 8) {
          this.grenadeCd = 18 + Math.random() * 15; this.throwGrenade(this.lastSeen);
        }
        if (this.allyTarget) { this.aimAt(this.allyTarget.pos, dt, 8); wantAim = 1; this.suppressT -= dt; if (this.suppressT <= 0 && this.reloadT <= 0) { this.suppressT = 0.9 + Math.random() * 1.4; this.suppress(this.allyTarget.pos.clone().add(V(0, -0.4, 0))); if (this.mgr.tdm && this.facingDot(this.allyTarget.pos) >= 0.8) { const t = this.allyTarget; for (let k = 0; k < 3; k++) if (Math.random() < this.G.diff.acc * 0.9) setTimeout(() => { if (t.alive && this.alive && !(this.stun > 0)) t.takeDamage(this.G.diff.dmg * 1.6, t.pos.clone().sub(this.pos).normalize(), { point: t.pos.clone().add(V(0, 1.3, 0)), force: 3 }); }, 120 + k * 110); } } }
        // suppressive fire at the player's last known position (keeps them pinned behind cover)
        if (this.lastSeen && since < 5 && since > 0.6 && this.role !== 'flank' && this.reloadT <= 0 && this.pos.distanceTo(this.lastSeen) < 45) {
          this.suppressT -= dt;
          if (this.suppressT <= 0) { this.suppressT = 1.6 + Math.random() * 2.2; this.suppress(this.lastSeen); }
          this.aimAt(this.lastSeen, dt, 6); wantAim = 1;
          if (!this.holdPosition && this.role === 'rifle' && since < 3) { /* hold and suppress */ }
        }
        if (this.role === 'flank' && this.flankPos && !this.holdPosition) {
          if (this.pos.distanceTo(this.flankPos) > 1.5) { moveDir = this.followPath(this.flankPos, dt); desiredSpeed = 4.2; }
          else { this.role = 'rifle'; this.flankPos = null; this.lastSeen = P.pos.clone(); }
        } else if (this.lastSeen && !this.holdPosition && !(since < 3 && this.role === 'rifle' && this.pos.distanceTo(this.lastSeen) < 30 && Math.random() < 0.985)) {
          if (this.pos.distanceTo(this.lastSeen) > 2.5) { moveDir = this.followPath(this.lastSeen, dt); desiredSpeed = since > 4 ? 3.2 : 2.2; }
          else if (since > 12) { this.state = 'alert'; this.investigate = null; this.alertT = 8; }
        } else if (this.lastSeen) this.aimAt(this.lastSeen, dt, 5);
      }
      if (this.coverTarget) {
        if (this.pos.distanceTo(this.coverTarget) > 0.8) { moveDir = this.followPath(this.coverTarget, dt); desiredSpeed = 3.5; }
        else { this.coverTarget = null; this.preferCrouch = true; }
      }
    }
    if (this.stun > 0) { moveDir = null; this.yaw += Math.sin(G.time * 7) * dt; }

    // never sprint backwards: while aiming at something, moving away from the facing direction is a slow walk
    if (moveDir && this._lock) desiredSpeed = this.capBackSpeed(moveDir, desiredSpeed);
    // movement integration
    const sp = desiredSpeed * this.speedMul;
    const tv = moveDir ? moveDir.clone().multiplyScalar(sp) : V();
    this.vel.x += (tv.x - this.vel.x) * Math.min(1, dt * 8); this.vel.z += (tv.z - this.vel.z) * Math.min(1, dt * 8);
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    // separation
    for (const o of this.mgr.list) if (o !== this && o.alive) {
      const dx = this.pos.x - o.pos.x, dz = this.pos.z - o.pos.z, d2 = dx * dx + dz * dz;
      if (d2 < 0.5 && d2 > 1e-4) { const d = Math.sqrt(d2), p = (0.7 - d) * 0.5; this.pos.x += dx / d * p; this.pos.z += dz / d * p; }
    }
    const res = G.world.collideCylinder(this.pos, 0.32, 1.7, this.vel, 0.4);
    this.pos.y = res.groundY; this.groundY = res.groundY;
    if (moveDir && !this._lock) this.faceTo(this.pos.clone().add(moveDir), dt, 6);
    const hs = Math.hypot(this.vel.x, this.vel.z);
    this.setAnim(dt, hs);
    this.aimBlend += ((wantAim ? 1 : 0) - this.aimBlend) * Math.min(1, dt * 5);
    if (!(this.state === 'combat' && this.seesPlayer)) this.aimPitch *= 1 - Math.min(1, dt * 3);
    // footsteps (audible when close)
    if (hs > 1) { this.stepD = (this.stepD || 0) + hs * dt; if (this.stepD > 1.8) { this.stepD = 0; if (P.pos.distanceTo(this.pos) < 18) audio.play('step_' + (G.world.groundMat === 'sand' ? 'sand' : 'dirt'), { pos: this.pos, vol: hs > 3 ? 0.9 : 0.5, reverb: 0.1 }); } }
    this.syncModel(dt);
  }

  perceive(dt) {
    const G = this.G, P = G.player, D = G.diff;
    if (!P.alive) { this.seesPlayer = false; return; }
    const pEye = P.eyePos(V()), eye = this.eye.clone();
    const toP = pEye.clone().sub(eye); const dist = toP.length(); toP.divideScalar(dist);
    const fwd = V(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const cone = toP.dot(fwd);
    const night = G.level?.night;
    let range = night ? (P.flashlightOn ? 60 : 32) : 85;
    if (this.state === 'combat') range *= 1.6;
    let can = dist < range && (cone > 0.2 || dist < 4 || this.state === 'combat');
    if (can) {
      // check head and chest
      const chest = P.pos.clone().add(V(0, P.crouch ? 0.7 : 1.2, 0));
      can = (G.world.lineOfSight(eye, pEye) || G.world.lineOfSight(eye, chest)) && !G.effects.smokeBlocks(eye, pEye);
    }
    // Team Deathmatch: shoot at whichever opponent is closer, not always the player
    if (can && this.mgr.tdm && this.mgr.allies?.length) {
      const pd = P.pos.distanceTo(this.pos);
      if (this.mgr.allies.some(a => a.alive && a.pos.distanceTo(this.pos) < pd * 0.8 && G.world.lineOfSight(eye, a.pos.clone().add(V(0, 1.4, 0))))) can = false;
    }
    this.seesPlayer = can && this.awareness >= 1;
    // otherwise look for squadmates to fight
    this.allyTarget = null;
    if (!can && this.mgr.allies?.length) {
      for (const a of this.mgr.allies) {
        if (a.pos.distanceTo(this.pos) > 45) continue;
        if (G.world.lineOfSight(eye, a.pos.clone().add(V(0, 1.4, 0)))) { this.allyTarget = a; if (this.state !== 'combat') { this.state = 'combat'; this.awareness = 1; this.react = D.react; } break; }
      }
    }
    if (can) {
      const rate = D.awareness * (1.6 - dist / range) * (P.crouch ? 0.6 : 1) * (P.sprint ? 1.4 : 1) * (this.state === 'alert' ? 2.5 : 1) * (cone > 0.7 ? 1.4 : 0.7);
      this.awareness = Math.min(1, this.awareness + rate * dt * 1.4);
      if (this.awareness >= 1) {
        if (this.state !== 'combat') { this.state = 'combat'; this.react = D.react * (0.7 + Math.random() * 0.6); this.mgr.callout(this); }
        this.seesPlayer = true; this.lastSeen = P.pos.clone(); this.lastSeenT = G.time;
      }
    } else {
      if (this.state !== 'combat') this.awareness = Math.max(0, this.awareness - dt * 0.15);
    }
  }

  shootLogic(dt, dist) {
    const G = this.G, P = G.player, D = G.diff;
    this.fireCd -= dt;
    if (this.fireCd > 0) return;
    if (this.facingDot(P.pos) < 0.85) return; // only fire once the rifle is actually pointing at the player
    if (this.burst <= 0) { this.burst = 2 + ((Math.random() * 4) | 0); }
    this.burst--;
    if (--this.mag <= 0) { this.reloadT = 2.4 + Math.random() * 0.8; this.burst = 0; this.mgr.shout(this, 'reload'); audio.play('magOut', { pos: this.pos, vol: 0.6 }); }
    this.fireCd = this.burst > 0 ? 0.1 + Math.random() * 0.03 : 0.5 + Math.random() * 0.9;
    if (dist > 110) return;
    // hit chance
    let chance = D.acc * Math.max(0.25, 1 - dist / 90) * (P.crouch ? 0.8 : 1) * (1 - P.moveAmount * 0.35) * (P.sprint ? 0.7 : 1) * Math.min(1, 0.45 + (G.time - this.lastSeenT + 1) * 0.0) ;
    this.shotsAtPlayer = (this.shotsAtPlayer || 0) + 1;
    if (this.shotsAtPlayer < 3) chance *= 0.4; // first shots warn
    if (this.stun > 0) chance = 0;
    const muzzle = this.muzzleWorld();
    const pChest = P.pos.clone().add(V(0, P.crouch ? 0.8 : 1.25, 0));
    G.effects.muzzleWorld(muzzle, pChest.clone().sub(muzzle).normalize(), 0.8);
    audio.shot(this.mgr.weaponSound || 'ak', muzzle, false);
    G.alertEnemies(this.pos, 35, this);
    if (Math.random() < chance) {
      P.damage(D.dmg * (0.8 + Math.random() * 0.4), this.pos);
      if (Math.random() < 0.3) G.effects.tracer(muzzle, pChest);
    } else {
      // miss: bullet lands near the player
      const off = V((Math.random() - 0.5) * 2.5, (Math.random() - 0.4) * 1.6, (Math.random() - 0.5) * 2.5);
      const tgt = pChest.clone().add(off); const dir = tgt.clone().sub(muzzle).normalize();
      const hit = G.world.raycast(muzzle, dir, 200);
      if (hit && hit.dist < muzzle.distanceTo(tgt) + 15) { G.effects.impact(hit.point, hit.normal, hit.mat); if (hit.point.distanceTo(P.pos) < 12) audio.play('hit_' + (hit.mat === 'metal' ? 'metal' : hit.mat === 'wood' ? 'wood' : hit.mat === 'dirt' || hit.mat === 'sand' || hit.mat === 'grass' ? 'dirt' : 'concrete'), { pos: hit.point, vol: 0.6 }); }
      if (Math.random() < 0.35) G.effects.tracer(muzzle, hit ? hit.point : tgt);
      // whiz if passing close
      const [cd] = raySeg(muzzle, dir, P.eyePos(V()), P.eyePos(V()).add(V(0, 0.01, 0)));
      if (cd < 2.0) { audio.play('whiz', { pos: P.eyePos(V()).addScaledVector(dir, -1), vol: 0.9, reverb: 0 }); P.shake = Math.min(1, P.shake + 0.08); G.hud.suppress(); }
    }
  }

  // fire a burst at a remembered position (misses into the player's cover)
  suppress(at) {
    if (this.facingDot(at) < 0.8) return;
    const G = this.G, muzzle = this.muzzleWorld();
    const n = 2 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) setTimeout(() => {
      if (!this.alive || this.stun > 0 || this.facingDot(at) < 0.75) return;
      const tgt = at.clone().add(V((Math.random() - 0.5) * 2, 0.6 + Math.random() * 1.2, (Math.random() - 0.5) * 2));
      const m = this.muzzleWorld(), dir = tgt.clone().sub(m).normalize();
      G.effects.muzzleWorld(m, dir, 0.8); audio.shot(this.mgr.weaponSound || 'ak', m, false);
      const hit = G.world.raycast(m, dir, 120);
      if (hit) { G.effects.impact(hit.point, hit.normal, hit.mat); if (hit.point.distanceTo(G.player.pos) < 6) { audio.play('hit_concrete', { pos: hit.point, vol: 0.7 }); G.player.shake = Math.min(1, G.player.shake + 0.05); G.hud.suppress(); } }
      if (Math.random() < 0.4) G.effects.tracer(m, hit ? hit.point : tgt);
      if (--this.mag <= 0) { this.reloadT = 2.6; this.mgr.shout(this, 'reload'); }
    }, k * 110);
  }

  muzzleWorld() {
    if (this.rifle) { this.rifle.updateMatrixWorld(true); return V(0, 0.03, -0.78).applyMatrix4(this.rifle.matrixWorld); }
    return this.pos.clone().add(V(0, 1.4, 0));
  }

  throwGrenade(target) {
    const from = this.pos.clone().add(V(0, 1.7, 0));
    const d = target.clone().sub(from); const flat = Math.hypot(d.x, d.z);
    const t = Math.max(0.8, flat / 13);
    const v = V(d.x / t, (d.y + 0.5 * 20 * t * t * 0.5) / t, d.z / t);
    this.G.spawnGrenade('frag', from, v, false); this.mgr.shout(this, 'grenade');
    this.G.hud.grenadeWarning();
  }

  aimAt(p, dt, k) { this._lock = true; this.faceTo(p, dt, k); }
  // how squarely the body (and rifle) faces a point: 1 = dead ahead, -1 = directly behind
  facingDot(p) {
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z, l = Math.hypot(dx, dz);
    if (l < 0.5) return 1;
    return (-Math.sin(this.bodyYaw) * dx - Math.cos(this.bodyYaw) * dz) / l;
  }
  capBackSpeed(dir, speed) {
    const c = -Math.sin(this.yaw) * dir.x - Math.cos(this.yaw) * dir.z;
    return c < -0.2 ? Math.min(speed, 1.4) : c < 0.4 ? Math.min(speed, 2.0) : speed;
  }

  faceTo(p, dt, k) {
    const want = Math.atan2(-(p.x - this.pos.x), -(p.z - this.pos.z));
    let d = want - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw += d * Math.min(1, dt * k);
  }

  steer(tgt) { const d = V(tgt.x - this.pos.x, 0, tgt.z - this.pos.z); return d.lengthSq() > 0.01 ? d.normalize() : null; }

  followPath(tgt, dt) {
    const G = this.G;
    this.repathT -= dt;
    if (!this.path || this.repathT <= 0 || (this.pathGoal && this.pathGoal.distanceTo(tgt) > 2)) {
      this.repathT = 1.5 + Math.random();
      this.path = G.world.findPath(this.pos, tgt); this.pathIdx = 0; this.pathGoal = tgt.clone();
      if (!this.path) return this.steer(tgt);
    }
    while (this.pathIdx < this.path.length && this.pos.distanceTo(_a.set(this.path[this.pathIdx].x, this.pos.y, this.path[this.pathIdx].z)) < 0.6) this.pathIdx++;
    if (this.pathIdx >= this.path.length) return this.steer(tgt);
    return this.steer(this.path[this.pathIdx]);
  }

  pickCover(threat) {
    const G = this.G; let best = null, bs = Infinity;
    for (const c of G.world.coverPoints) {
      const d = c.distanceTo(this.pos); if (d > 14 || d < 1.5) continue;
      // cover should be between me and threat-ish: from cover, threat not visible at crouch height
      const lowEye = c.clone().add(V(0, 1.0, 0)); const te = threat.clone().add(V(0, 1.4, 0));
      if (G.world.lineOfSight(lowEye, te)) continue;
      const s = d + c.distanceTo(threat) * 0.2;
      if (s < bs) { bs = s; best = c; }
    }
    if (best) this.coverTarget = best.clone();
  }

  // ---------------- squadmate AI (plot armour: they cannot die, but they fight for real) ----------------
  updateAlly(dt) {
    const G = this.G, P = G.player; let speed = 0, dir = null;
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = 0.3 + Math.random() * 0.2;
      // nearest hostile we can see
      let best = null, bd = this.engageRange || 55;
      const eye = this.pos.clone().add(V(0, 1.6, 0));
      for (const e of this.mgr.list) {
        if (!e.alive || e.friendly || e.hostage) continue;
        const d = e.pos.distanceTo(this.pos); if (d > bd) continue;
        if (G.world.lineOfSight(eye, e.pos.clone().add(V(0, 1.3, 0))) && !G.effects.smokeBlocks(eye, e.pos)) { bd = d; best = e; }
      }
      this.target = best;
    }
    const t = this.target && this.target.alive ? this.target : null;
    if (t) {
      this.faceTo(t.pos, dt, 8); this.aimBlend += (1 - this.aimBlend) * Math.min(1, dt * 6);
      this.aimPitch = Math.atan2(t.pos.y + 1.2 - (this.pos.y + 1.45), Math.hypot(t.pos.x - this.pos.x, t.pos.z - this.pos.z));
      this.fireCd -= dt;
      if (this.fireCd <= 0 && this.facingDot(t.pos) > 0.85) {
        if (this.burst <= 0) this.burst = 3 + ((Math.random() * 3) | 0);
        this.burst--; this.fireCd = this.burst > 0 ? 0.11 : 0.6 + Math.random() * 0.9;
        const m = this.muzzleWorld(), aim = t.pos.clone().add(V((Math.random() - 0.5) * 0.6, 1.1 + Math.random() * 0.5, (Math.random() - 0.5) * 0.6));
        G.effects.muzzleWorld(m, aim.clone().sub(m).normalize(), 0.8); audio.shot(this.allySound || 'ar', m, false);
        if (Math.random() < 0.35) G.effects.tracer(m, aim);
        if (Math.random() < (this.accuracy ?? 0.22)) {
          const d = aim.clone().sub(m).normalize();
          G.effects.blood(aim, d, 1);
          if (t.takeDamage((28 + Math.random() * 14) * (this.dmgMul ?? 1), d, { point: aim, force: 3.5 })) { G.onEnemyKilled?.(t); if (Math.random() < 0.5) this.callout('kill'); }
        }
        G.alertEnemies(this.pos, 35, this);
      }
    } else this.aimBlend += (0.25 - this.aimBlend) * Math.min(1, dt * 3);
    // movement: scripted route, or stay near the player
    if (this.route && !this.holdRoute && this.routeIdx < (this.holdAt ?? Infinity)) {
      const wp = this.route[this.routeIdx];
      if (wp) {
        const so = [[0, 0], [1.8, 1], [-1.8, 1], [0, 2.2], [2.4, 2.6], [-2.4, 2.6]][(this.squadSlot || 0) % 6];
        const w = V(wp[0] + so[0], 0, wp[1] + so[1]);
        if (this.pos.distanceTo(w) < 1.2) { this.routeIdx++; this.onWaypoint?.(this.routeIdx); }
        else if (!(t && this.stopToFight)) { dir = this.followPath(w, dt); speed = this.routeSpeed || 2.4; }
      }
    } else if (this.route) { /* holding position */ } else if (!this.stayPut) {
      const side = (this.squadSlot || 0) % 2 ? 1 : -1;
      const back = V(-Math.sin(P.yaw), 0, -Math.cos(P.yaw)).multiplyScalar(-2.5 - (this.squadSlot || 0) * 1.2);
      const goal = P.pos.clone().add(back).add(V(Math.cos(P.yaw) * side * 2.2, 0, -Math.sin(P.yaw) * side * 2.2));
      const d = this.pos.distanceTo(goal);
      if (d > 2.5) { dir = d > 6 ? this.followPath(goal, dt) : this.steer(goal); speed = d > 10 ? 5 : 3; }
    }
    if (dir && t) speed = this.capBackSpeed(dir, speed);
    if (dir) { this.vel.x += (dir.x * speed - this.vel.x) * Math.min(1, dt * 8); this.vel.z += (dir.z * speed - this.vel.z) * Math.min(1, dt * 8); }
    else { this.vel.x *= 0.8; this.vel.z *= 0.8; }
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    const res = G.world.collideCylinder(this.pos, 0.32, 1.7, this.vel, 0.4); this.pos.y = res.groundY; this.groundY = res.groundY;
    if (dir && !t) this.faceTo(this.pos.clone().add(dir), dt, 6);
    this.setAnim(dt, Math.hypot(this.vel.x, this.vel.z));
    this.syncModel(dt);
  }
  callout(kind) { const L = { kill: ['Tango down!', 'Got him!', 'Target down.'], move: ['Moving up!', 'On me!'] }[kind]; if (L && this.name) this.G.radio(this.name, L[(Math.random() * L.length) | 0]); }

  updateHostage(dt) {
    const G = this.G, P = G.player;
    let speed = 0, dir = null;
    if (this.follow) {
      const d = this.pos.distanceTo(P.pos);
      if (d > 2.5) { dir = d > 4 ? this.followPath(P.pos, dt) : this.steer(P.pos); speed = d > 8 ? 5.2 : 2.8; }
      // stuck recovery: if we barely moved for a while while far behind, hop to a free cell near the player
      this.stuckT = (this.stuckT || 0) + dt;
      if (this.stuckT > 3) {
        const moved = this._lastP ? this._lastP.distanceTo(this.pos) : 99; this._lastP = this.pos.clone(); this.stuckT = 0;
        if (moved < 1.5 && d > 10) {
          const back = P.pos.clone().addScaledVector(P.forward(V()).setY(0).normalize(), -3);
          const [cx, cz] = G.world.navCell(back); const f = G.world.nearestFree(cx, cz);
          if (f) { this.pos.copy(G.world.cellPos(f[0], f[1])); this.path = null; }
        }
      }
    }
    if (dir) { this.vel.x = dir.x * speed; this.vel.z = dir.z * speed; } else { this.vel.x *= 0.8; this.vel.z *= 0.8; }
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    const res = G.world.collideCylinder(this.pos, 0.32, 1.7, this.vel, 0.4); this.pos.y = res.groundY;
    if (dir) this.faceTo(this.pos.clone().add(dir), dt, 6); else if (this.follow) this.faceTo(P.pos, dt, 3);
    this.setAnim(dt, Math.hypot(this.vel.x, this.vel.z));
    this.syncModel(dt);
  }

  dispose() { this.G.scene.remove(this.model); if (this.rifle) this.G.scene.remove(this.rifle); }
}

export class EnemyManager {
  constructor(G) { this.G = G; this.list = []; }
  async init(weaponId = 'ak47') {
    await loadSoldier();
    this.weaponId = weaponId;
    this.weaponSound = { ak47: 'ak', m4a1: 'ar', mp5: 'smg', m249: 'lmg' }[weaponId] || 'ak';
    this.rifleTemplate = await buildThirdPersonRifle(weaponId === 'ak47' ? 'ak' : 'm4');
  }
  // enemies alternate between the armoured soldier and the re-dyed operator so squads look mixed
  pickEnemyModel() { this._mi = (this._mi || 0) + 1; return templates.swat && this._mi % 2 ? 'swat' : 'Soldier'; }
  spawn(opts) { const e = new Enemy(this, opts); this.list.push(e); if (e.friendly) (this.allies ||= []).push(e); return e; }
  get alive() { return this.list.filter(e => e.alive && !e.hostage && !e.friendly); }
  update(dt) { for (const e of this.list) e.update(dt); this.tactics(dt); }
  // cinematics: soldiers keep breathing/idling but don't think or shoot
  animate(dt) { for (const e of this.list) { if (!e.alive) { e.syncModel(dt); continue; } e.vel.set(0, 0, 0); e.setAnim(dt, 0); e.syncModel(dt); } }
  raycast(o, d, maxDist) {
    let best = null;
    for (const e of this.list) { if (e.friendly) continue; if (e.hostage && !this.G.hitHostages) { const h = e.raycast(o, d, maxDist); if (h && (!best || h.dist < best.dist)) best = h; continue; } const h = e.raycast(o, d, maxDist); if (h && (!best || h.dist < best.dist)) best = h; }
    return best;
  }
  meleeTarget(pos, fwd, range) {
    let best = null, bd = range;
    for (const e of this.list) {
      if (!e.alive || e.hostage || e.friendly) continue; const d = e.pos.distanceTo(pos);
      if (d < bd && V(e.pos.x - pos.x, 0, e.pos.z - pos.z).normalize().dot(V(fwd.x, 0, fwd.z).normalize()) > 0.5) { bd = d; best = e; }
    }
    return best;
  }
  alert(pos, radius, source) {
    for (const e of this.list) {
      if (!e.alive || e.hostage || e.friendly || e === source) continue;
      if (e.pos.distanceTo(pos) < radius && e.state !== 'combat') {
        e.state = 'alert'; e.investigate = pos.clone(); e.alertT = 8; e.awareness = Math.max(e.awareness, 0.5);
      }
    }
  }
  shout(src, kind) {
    const G = this.G; if (!src.alive || G.settings.voices === false) return;
    const now = G.time; if (now - (this._lastShout || -9) < 3.5) return;
    if (src.pos.distanceTo(G.player.pos) > 32) return;
    const L = { contact: ['Contact!', 'Enemy spotted!', 'There he is!'], reload: ['Reloading!', 'Changing mag!', 'Cover me, reloading!'], flank: ['Flank him!', 'Go around the side!', 'Move left, move left!'], grenade: ['Grenade!', 'Frag out!', 'Get down!'], down: ['Man down!', 'We lost one!', 'He got Petrov!'], push: ['He\'s reloading, push!', 'Push now!', 'Move up!'], back: ['Fall back!', 'Pull back to cover!'] }[kind];
    if (!L) return; this._lastShout = now;
    const line = L[(Math.random() * L.length) | 0];
    G.hud.enemyShout?.(line);
    src.voice ??= (Math.random() * 4) | 0; audio.shout(line, src.pos, src.voice);
  }

  // squad brain: runs a few times per second
  tactics(dt) {
    const G = this.G, P = G.player;
    this._tT = (this._tT || 0) - dt; if (this._tT > 0) return; this._tT = 0.5;
    const fighters = this.list.filter(e => e.alive && !e.hostage && !e.friendly && e.state === 'combat' && e.pos.distanceTo(P.pos) < 60);
    // send one flanker at a time when 3+ enemies are engaged and the player is dug in
    this._flankCd = (this._flankCd || 6) - 0.5;
    if (fighters.length >= 3 && this._flankCd <= 0 && !fighters.some(e => e.role === 'flank')) {
      const c = fighters.filter(e => !e.holdPosition && e.reloadT <= 0).sort((a, b) => a.pos.distanceTo(P.pos) - b.pos.distanceTo(P.pos))[1];
      if (c) {
        const to = V(c.pos.x - P.pos.x, 0, c.pos.z - P.pos.z).normalize(); const side = Math.random() < 0.5 ? 1 : -1;
        const flank = P.pos.clone().add(V(-to.z * side, 0, to.x * side).multiplyScalar(11)).addScaledVector(to, 3);
        const [fx, fz] = G.world.navCell(flank), f = G.world.nearestFree(fx, fz);
        if (f) { c.role = 'flank'; c.flankPos = G.world.cellPos(f[0], f[1]); this.shout(c, 'flank'); this._flankCd = 14 + Math.random() * 8; }
      }
    }
    // morale: if the squad is getting wrecked, the wounded fall back
    const dead = this.list.filter(e => !e.alive && !e.hostage && !e.friendly && e.pos.distanceTo(P.pos) < 40).length;
    if (dead >= 3 && fighters.length && dead > fighters.length) for (const e of fighters) if (e.hp < G.diff.hp * 0.6 && !e.coverTarget && !e.holdPosition && Math.random() < 0.3) { e.pickCover(P.pos); this.shout(e, 'back'); }
    // throw back the player's grenades
    for (const g of G.grenades) {
      if (!g.byPlayer || g.type !== 'frag' || g.thrownBack || g.fuse < 1.2 || !g.stuck) continue;
      const e = this.list.find(x => x.alive && !x.hostage && !x.friendly && x.stun <= 0 && x.pos.distanceTo(g.pos) < 2.6);
      if (e && Math.random() < 0.35) {
        g.thrownBack = true; this.shout(e, 'grenade');
        setTimeout(() => {
          if (!e.alive || !G.grenades.includes(g)) return;
          const from = e.pos.clone().add(V(0, 1.6, 0)), d = P.pos.clone().sub(from); const flat = Math.hypot(d.x, d.z), t = Math.max(0.7, flat / 13);
          g.pos.copy(from); g.vel.set(d.x / t, (d.y + 7.5 * t * t) / t, d.z / t); g.stuck = false; g.byPlayer = false; g.fuse = Math.max(g.fuse, 1.2);
          G.hud.toast('GRENADE THROWN BACK!', 1.5);
        }, 500);
      }
    }
  }

  callout(src) {
    this.shout(src, 'contact');
    // squad mates nearby are told where the player is
    for (const e of this.list) if (e !== src && e.alive && !e.hostage && !e.friendly && e.pos.distanceTo(src.pos) < 25 && e.state !== 'combat') {
      e.state = 'alert'; e.investigate = this.G.player.pos.clone(); e.awareness = Math.max(e.awareness, 0.7);
    }
  }
  flash(pos, radius) {
    for (const e of this.list) {
      if (!e.alive) continue; const d = e.pos.distanceTo(pos);
      if (d < radius && this.G.world.lineOfSight(e.eye.clone(), pos.clone().add(V(0, 0.3, 0)))) e.stun = 4 * (1 - d / radius) + 1.5;
    }
  }
  clear() { for (const e of this.list) e.dispose(); this.list = []; this.allies = []; }
}
