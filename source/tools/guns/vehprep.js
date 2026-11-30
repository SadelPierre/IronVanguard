// Vehicle prep: keep/drop meshes, orient, scale, ground, split spinning parts, fix materials, export.
window.VSPEC = {
  heli: { file: 'veh/sikorsky_uh-60_black_hawk/scene.gltf', keep: n => /^Object_(12|13|29|3[0-6]|38|40|41|4[2-7]|50)$/.test(n), rotY: Math.PI, len: 19.76, spin: { match: n => /^Object_3[0-6]$/.test(n), axis: 'y', clusters: 1 }, tint: 0.8 },
  btr: { file: 'veh/btr-80a_apc/scene.gltf', keep: () => true, rotY: 0, len: 7.65, tint: 0.62 },
  ural: { file: 'veh/ural_4320/scene.gltf', keep: () => true, rotY: 0, len: 7.37 },
  c130: { file: 'veh/lockheed_ac-130_hercules/scene.gltf', keep: n => /^Object_(14|29|4[4-8]|5[2-9]|64)$/.test(n), rotY: Math.PI, len: null, spin: { match: n => /^Object_4[4-8]$/.test(n), axis: 'z', clusters: 4 }, tint: 0.62 },
  cruiser: { file: 'veh/toyota_land_cruiser/scene.gltf', keep: n => !/^Plane001/.test(n), rotY: 0, len: 4.8, opaque: true },
  redcar: { file: 'veh/btrgaz/scene.gltf', keep: n => n === 'Object620_24_-_Defaults_0', pca: true, len: 5.7, opaque: true },
  armcar: { file: 'veh/btrgaz/scene.gltf', keep: n => n === 'Object620_24_-_Default_0', pca: true, len: 5.7, opaque: true },
};
function bakeAll(root, keep) {
  root.updateMatrixWorld(true); const out = [];
  root.traverse(o => { if (!o.isMesh || !keep(o.name)) return; const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); const m = new THREE.Mesh(g, o.material); m.name = o.name; out.push(m); });
  return out;
}
window.prepVehicle = async (key) => {
  const S = VSPEC[key]; const gl = await loadG(S.file);
  let meshes = bakeAll(gl.scene, S.keep);
  let rotY = S.rotY || 0;
  if (S.pca) { // align the long horizontal axis with Z
    let sxx = 0, szz = 0, sxz = 0, n = 0, mx = 0, mz = 0; const v = new THREE.Vector3();
    for (const m of meshes) { const P = m.geometry.attributes.position; for (let i = 0; i < P.count; i += 3) { v.fromBufferAttribute(P, i); mx += v.x; mz += v.z; n++; } }
    mx /= n; mz /= n;
    for (const m of meshes) { const P = m.geometry.attributes.position; for (let i = 0; i < P.count; i += 3) { v.fromBufferAttribute(P, i); const dx = v.x - mx, dz = v.z - mz; sxx += dx * dx; szz += dz * dz; sxz += dx * dz; } }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz); // angle of principal axis from +X
    rotY = ang - Math.PI / 2 + (S.pcaFlip ? Math.PI : 0);
  }
  const R = new THREE.Matrix4().makeRotationY(rotY);
  for (const m of meshes) m.geometry.applyMatrix4(R);
  let bb = new THREE.Box3(); for (const m of meshes) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox); }
  // scale: either to a target length along the long horizontal axis, or keep (already metres)
  const size = bb.getSize(new THREE.Vector3());
  const s = S.len ? S.len / Math.max(size.x, size.z) : 1;
  const c = bb.getCenter(new THREE.Vector3());
  const T = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-c.x, -bb.min.y, -c.z));
  for (const m of meshes) m.geometry.applyMatrix4(T);
  bb = new THREE.Box3(); for (const m of meshes) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox); }
  // materials
  const mats = new Map();
  for (const m of meshes) {
    if (!mats.has(m.material)) { const k = m.material.clone();
      if (S.opaque && k.transparent) { k.transparent = false; k.alphaTest = 0.5; k.depthWrite = true; }
      if (S.tint && k.color) k.color.multiplyScalar(S.tint);
      mats.set(m.material, k); }
    m.material = mats.get(m.material);
  }
  const root = new THREE.Group(); root.name = 'veh_' + key;
  const body = new THREE.Group(); body.name = 'body'; root.add(body);
  const hubs = [];
  if (S.spin) {
    const spinM = meshes.filter(m => S.spin.match(m.name)); meshes = meshes.filter(m => !S.spin.match(m.name));
    // cluster triangles of the spinning meshes along the axis (e.g. 4 propellers along the wing)
    const tris = []; const v = new THREE.Vector3();
    for (const m of spinM) { const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry; const P = g.attributes.position; for (let i = 0; i < P.count; i += 3) { let a = 0; for (let k = 0; k < 3; k++) a += P.getComponent(i + k, S.spin.axis === 'z' ? 2 : S.spin.axis === 'y' ? 1 : 0); tris.push({ m, g, i, a: a / 3 }); } }
    const vals = tris.map(t => t.a).sort((a, b) => a - b);
    let cent = Array.from({ length: S.spin.clusters }, (_, i) => vals[Math.floor((i + 0.5) / S.spin.clusters * vals.length)]);
    for (let it = 0; it < 20; it++) { const sum = cent.map(() => [0, 0]); for (const t of tris) { let bi = 0; for (let j = 1; j < cent.length; j++) if (Math.abs(t.a - cent[j]) < Math.abs(t.a - cent[bi])) bi = j; t.c = bi; sum[bi][0] += t.a; sum[bi][1]++; } cent = sum.map((s2, j) => s2[1] ? s2[0] / s2[1] : cent[j]); }
    for (let j = 0; j < cent.length; j++) {
      const byMat = new Map();
      for (const t of tris) if (t.c === j) { const key2 = t.m.material; if (!byMat.has(key2)) byMat.set(key2, { pos: [], uv: [], nor: [] }); const B = byMat.get(key2); const P = t.g.attributes.position, U = t.g.attributes.uv, N = t.g.attributes.normal; for (let k = 0; k < 3; k++) { B.pos.push(P.getX(t.i + k), P.getY(t.i + k), P.getZ(t.i + k)); if (U) B.uv.push(U.getX(t.i + k), U.getY(t.i + k)); if (N) B.nor.push(N.getX(t.i + k), N.getY(t.i + k), N.getZ(t.i + k)); } }
      const grp = new THREE.Group(); grp.name = 'spin' + j; const hb = new THREE.Box3();
      const parts = [];
      for (const [mat, B] of byMat) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(B.pos, 3)); if (B.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2)); if (B.nor.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(B.nor, 3)); g.computeBoundingBox(); hb.union(g.boundingBox); parts.push(new THREE.Mesh(g, mat)); }
      const hc = hb.getCenter(new THREE.Vector3());
      for (const p of parts) { p.geometry.translate(-hc.x, -hc.y, -hc.z); grp.add(p); }
      grp.position.copy(hc); root.add(grp); hubs.push(hc.toArray().map(x => +x.toFixed(3)));
    }
  }
  for (const m of meshes) body.add(m);
  window._veh = root;
  return { bb: [bb.min.toArray().map(x => +x.toFixed(2)), bb.max.toArray().map(x => +x.toFixed(2))], scale: +s.toFixed(5), hubs, n: meshes.length };
};
window.exportVeh = async () => { const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js'); const buf = await new GLTFExporter().parseAsync(window._veh, { binary: true }); const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
