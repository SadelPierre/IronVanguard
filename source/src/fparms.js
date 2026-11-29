// First-person arms cut from the squad rifleman model (ACU sleeves + gloves) and posed with two-bone IK
// so the hands sit on each gun's grip and handguard. Everything here works in viewmodel (camera) space.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

const ARM = /^mixamorig:?(Left|Right)(Arm|ForeArm|Hand.*)$/;
const FINGERS = ['Index', 'Middle', 'Ring', 'Pinky'];
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();

let cutCache = null;
function cutGeometry(template) { // keep only triangles skinned (mostly) to the arms and hands
  if (cutCache) return cutCache;
  cutCache = new Map();
  template.traverse(o => {
    if (!o.isSkinnedMesh) return;
    const g = o.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, bones = o.skeleton.bones;
    const keep = new Uint8Array(si.count);
    for (let i = 0; i < si.count; i++) {
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
      keep[i] = ARM.test(bones[best].name) ? 1 : 0;
    }
    const idx = g.index.array, out = [];
    for (let t = 0; t < idx.length; t += 3) if (keep[idx[t]] && keep[idx[t + 1]] && keep[idx[t + 2]]) out.push(idx[t], idx[t + 1], idx[t + 2]);
    const ng = g.clone(); ng.setIndex(out); cutCache.set(o.name, out.length ? ng : null);
  });
  return cutCache;
}

// frame mapping: rotation taking (a0, b0) onto (a1, b1) (b's are made perpendicular to a's)
function frameRot(a0, b0, a1, b1, out) {
  const x0 = _a.copy(a0).normalize(), y0 = _b.copy(b0).addScaledVector(x0, -b0.dot(x0)).normalize(), z0 = _c.crossVectors(x0, y0);
  _m.makeBasis(x0, y0, z0);
  const x1 = _d.copy(a1).normalize(); const y1 = b1.clone().addScaledVector(x1, -b1.dot(x1)).normalize(); const z1 = new THREE.Vector3().crossVectors(x1, y1);
  _m2.makeBasis(x1, y1, z1);
  return out.setFromRotationMatrix(_m2.multiply(_m.transpose()));
}
function setWorldQuat(bone, qWorld) { bone.parent.getWorldQuaternion(_q3); bone.quaternion.copy(_q3.invert().multiply(qWorld)); bone.updateMatrixWorld(true); }

export class FPArms {
  // restyle the sleeves/gloves: fn(sourceMaterial) -> material
  setMaterials(fn) { const cache = new Map(); for (const o of this.meshes) { const m = o.userData.srcMat; if (!cache.has(m)) cache.set(m, fn(m)); o.material = cache.get(m); } }

  constructor(template) {
    const rig = this.root = SkeletonUtils.clone(template.scene);
    const cut = cutGeometry(template.scene);
    this.meshes = [];
    rig.traverse(o => {
      if (o.isSkinnedMesh) {
        const g = cut.get(o.name); if (!g) { o.visible = false; return; }
        o.geometry = g; o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
        o.userData.srcMat = o.material; this.meshes.push(o);
      }
    });
    this.B = {}; rig.traverse(b => { if (b.isBone) this.B[b.name.replace(/^mixamorig:?/, '')] = b; });
    rig.updateMatrixWorld(true);
    const wp = (n, v = new THREE.Vector3()) => this.B[n].getWorldPosition(v);
    this.len = {};
    this.bind = {};
    for (const s of ['Right', 'Left']) {
      this.len[s] = [wp(s + 'Arm').distanceTo(wp(s + 'ForeArm')), wp(s + 'ForeArm').distanceTo(wp(s + 'Hand'))];
      // bind (T-pose) reference frames
      const dir = wp(s + 'ForeArm').sub(wp(s + 'Arm')).normalize();
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rig.getWorldQuaternion(new THREE.Quaternion())); // character forward
      const up = new THREE.Vector3(0, 1, 0);
      this.bind[s] = {
        dir, fwd, up,
        hinge: new THREE.Vector3().crossVectors(dir, fwd).normalize(), // elbow hinge for a forward bend
        qArm: this.B[s + 'Arm'].getWorldQuaternion(new THREE.Quaternion()),
        qFore: this.B[s + 'ForeArm'].getWorldQuaternion(new THREE.Quaternion()),
        qHand: this.B[s + 'Hand'].getWorldQuaternion(new THREE.Quaternion()),
        fingers: wp(s + 'HandMiddle1').sub(wp(s + 'Hand')).normalize(),
        palm: new THREE.Vector3(0, -1, 0), // palms face down in the T-pose
      };
      this.bind[s].fingerQ = {};
      for (const f of [...FINGERS, 'Thumb']) for (let k = 1; k <= 3; k++) { const b = this.B[`${s}Hand${f}${k}`]; if (b) this.bind[s].fingerQ[f + k] = b.quaternion.clone(); }
    }
    this.side = { Right: {}, Left: {} };
  }

  // S: shoulder, T: grip point, fingers/palm: desired hand frame, pole: elbow hint, curl: finger wrap (radians per joint)
  solve(s, S, grip, fingers, palm, pole, curl = 1.1, thumb = 0.5) {
    const B = this.B, bd = this.bind[s], [la, lb] = this.len[s];
    const f = fingers.clone().normalize(), n = palm.clone().addScaledVector(f, -palm.dot(f)).normalize();
    const T = grip.clone().addScaledVector(f, -0.075).addScaledVector(n, -0.028); // wrist sits behind and above the palm
    const sh = S.clone(); let d = sh.distanceTo(T); const reach = (la + lb) * 0.985;
    if (d > reach) { sh.sub(T).setLength(reach).add(T); d = reach; } // reach: slide the (unseen) shoulder in
    if (d < Math.abs(la - lb) + 0.02) { sh.sub(T).setLength(Math.abs(la - lb) + 0.02).add(T); d = sh.distanceTo(T); }
    const u = T.clone().sub(sh).normalize();
    const x = (la * la - lb * lb + d * d) / (2 * d), h = Math.sqrt(Math.max(0, la * la - x * x));
    const p = pole.clone().addScaledVector(u, -pole.dot(u)).normalize();
    const E = sh.clone().addScaledVector(u, x).addScaledVector(p, h);
    // upper arm
    const arm = B[s + 'Arm'];
    arm.parent.updateMatrixWorld(true); arm.position.copy(arm.parent.worldToLocal(sh.clone()));
    const dU = E.clone().sub(sh), dF = T.clone().sub(E);
    const hinge = new THREE.Vector3().crossVectors(dU, dF); if (hinge.lengthSq() < 1e-8) hinge.copy(p).cross(u); hinge.normalize();
    setWorldQuat(arm, frameRot(bd.dir, bd.hinge, dU, hinge, _q).multiply(bd.qArm));
    setWorldQuat(B[s + 'ForeArm'], frameRot(bd.dir, bd.hinge, dF, hinge, new THREE.Quaternion()).multiply(bd.qFore));
    // the forearm bone may not reach T exactly (bone lengths are fixed); hand rotation is what matters visually
    setWorldQuat(B[s + 'Hand'], frameRot(bd.fingers, bd.palm, f, n, new THREE.Quaternion()).multiply(bd.qHand));
    // fingers wrap toward the palm
    const axis = new THREE.Vector3().crossVectors(f, n).normalize();
    for (const fn of FINGERS) for (let k = 1; k <= 3; k++) {
      const b = B[`${s}Hand${fn}${k}`]; if (!b) continue;
      b.quaternion.copy(bd.fingerQ[fn + k]); b.updateMatrixWorld(true);
      const c = (this.side[s].trigger && fn === 'Index') ? curl * 0.45 : curl;
      b.getWorldQuaternion(_q); _q2.setFromAxisAngle(axis, c * (k === 1 ? 0.9 : 1)); setWorldQuat(b, _q2.multiply(_q));
    }
    for (let k = 1; k <= 3; k++) { const b = B[`${s}HandThumb${k}`]; if (!b) continue; b.quaternion.copy(bd.fingerQ['Thumb' + k]); b.updateMatrixWorld(true); b.getWorldQuaternion(_q); _q2.setFromAxisAngle(axis, thumb * 0.6); setWorldQuat(b, _q2.multiply(_q)); }
  }
}
