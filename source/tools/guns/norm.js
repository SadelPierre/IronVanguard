// shared normalisation spec: rotate so barrel -> -Z, scale to real length, drop junk nodes
window.SPEC = {
  ak:     { file: 'raw/ak-47_classic_assault_rifle_kalashnikov/scene.gltf', rotY: 0, len: 0.88, drop: [] },
  m4:     { file: 'raw/ar-15_m4_m16_hk416_rifle_project/scene.gltf', rotY: Math.PI, len: 0.84, drop: [] },
  mp5:    { file: 'raw/low-poly_hk_mp510/scene.gltf', rotY: Math.PI / 2, len: 0.68, drop: [] },
  shotgun:{ file: 'raw/remington_870_police_magnum_12_gauge_shotgun/scene.gltf', rotY: 0, len: 0.97, drop: ['Object_2', 'Object_3'] },
  lmg:    { file: 'raw/low-poly_m249_saw/scene.gltf', rotY: Math.PI / 2, len: 1.04, drop: [] },
  magnum: { file: 'raw/desert_eagle/scene.gltf', rotY: Math.PI, len: 0.27, drop: ['BulletCase_low_Bullet_0', 'Bullet_low_Bullet_0'] },
};
window.normalize = async (key) => {
  const S = SPEC[key]; const g = await loadG(S.file); const src = g.scene;
  src.updateMatrixWorld(true);
  for (const n of S.drop) { const o = src.getObjectByName(n); if (o) o.parent.remove(o); }
  const piv = new THREE.Group(); piv.add(src); piv.rotation.y = S.rotY; piv.updateMatrixWorld(true);
  let bb = new THREE.Box3().setFromObject(piv); const s = S.len / (bb.max.z - bb.min.z); piv.scale.setScalar(s); piv.updateMatrixWorld(true);
  bb = new THREE.Box3().setFromObject(piv);
  // muzzle: average of vertices within 1.5cm of the front
  const v = new THREE.Vector3(); let n = 0; const acc = new THREE.Vector3();
  piv.traverse(o => { if (!o.isMesh) return; const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) { if (o.isSkinnedMesh) o.getVertexPosition(i, v); else v.fromBufferAttribute(p, i); v.applyMatrix4(o.matrixWorld); if (v.z < bb.min.z + 0.015) { acc.add(v); n++; } } });
  acc.multiplyScalar(1 / Math.max(1, n));
  const root = new THREE.Group(); root.name = key; root.add(piv);
  return { root, bb, muzzle: acc, scale: s };
};
// ---------- finalize: translate to game frame, split moving parts, fix materials, export ----------
window.PARAM = {
  // trig: trigger z in normalized frame; bore: bore y in normalized frame
  ak:     { trig: 0.080, bore: 0.079, mag: { region: [[-0.12, -0.145, -0.115], [0.12, 0.052, 0.05]] }, darkenMetal: 0.42, roughMin: 0.42 },
  m4:     { trig: -0.041, bore: 0.067, magNodes: ['Object_13', 'Object_12'] },
  mp5:    { trig: -0.002, bore: 0.044, magNodes: ['Object_14', 'Object_11', 'Object_12', 'Object_13'], recolor: true },
  shotgun:{ trig: 0.123, bore: 0.051, pump: { region: [[-0.1, 0.005, -0.312], [0.1, 0.058, -0.135]] } },
  lmg:    { trig: 0.121, bore: 0.048, magNodes: ['Object_23', 'Object_29'], recolor: 'soft' },
  magnum: { trig: 0.054, bore: 0.232, magNodes: ['Magazine_low_Magazine_0', 'MagazineBase_low_Magazine_0', 'BaseInside_low_Magazine_0'],
            slideNodes: ['Slide_low_Slide_0', 'RearSight_low_Slide_0', 'SlidePart_low_Slide_0', 'Safety_low_Slide_0', 'BoltMain_low_Slide_0', 'BoltAdd_low_Slide_0', 'BoltButton_low_Slide_0', 'BoltBack_low_Slide_0'], roughMin: 0.3 },
};
const BORE_Y = 0.035;
function bakeMeshes(root) { // returns world-baked meshes (geometry in root space)
  root.updateMatrixWorld(true); const out = [];
  root.traverse(o => { if (o.isMesh) { const g = o.geometry.clone();
    if (o.isSkinnedMesh) { o.skeleton.update(); const P = g.attributes.position, v = new THREE.Vector3(); for (let i = 0; i < P.count; i++) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld); P.setXYZ(i, v.x, v.y, v.z); } g.deleteAttribute('skinIndex'); g.deleteAttribute('skinWeight'); g.computeVertexNormals(); }
    else g.applyMatrix4(o.matrixWorld); const m = new THREE.Mesh(g, o.material); m.name = o.name; out.push(m); } });
  return out;
}
function splitRegion(mesh, box) { // move connected pieces entirely inside box into a new mesh
  const g = mesh.geometry; const idx = g.index ? g.index.array : null; if (!idx) return null;
  const P = g.attributes.position; const n = P.count; const par = new Int32Array(n).map((_, i) => i);
  const f = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < idx.length; t += 3) { const a = f(idx[t]), b = f(idx[t + 1]), c = f(idx[t + 2]); par[b] = a; par[f(c)] = a; }
  const inside = new Map(); const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { const r = f(i); v.fromBufferAttribute(P, i); const ok = box.containsPoint(v); inside.set(r, (inside.get(r) ?? true) && ok); }
  const A = [], B = [];
  for (let t = 0; t < idx.length; t += 3) (inside.get(f(idx[t])) ? B : A).push(idx[t], idx[t + 1], idx[t + 2]);
  if (!B.length) return null;
  const gA = g.clone(); gA.setIndex(A); const gB = g.clone(); gB.setIndex(B);
  mesh.geometry = gA; const m = new THREE.Mesh(gB, mesh.material); return m;
}
function canvasOf(img) { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0); return c; }
function fixMaterial(m, p, key) {
  if (p.recolor === 'soft') { const l = (m.color.r + m.color.g + m.color.b) / 3; m.metalness = l < 0.2 ? 0.45 : 0.25; m.roughness = l < 0.2 ? 0.5 : 0.6; return m; }
  if (p.recolor) { // untextured low-poly model: give it believable gunmetal / polymer finishes
    const c = m.color; const l = (c.r + c.g + c.b) / 3;
    if (m.name === 'transp' || (c.r > c.b * 1.3 && l > 0.25)) { m.color.setRGB(0.05, 0.05, 0.055); m.metalness = 0.6; m.roughness = 0.45; m.transparent = false; m.opacity = 1; }
    else { m.metalness = l < 0.08 ? 0.15 : 0.55; m.roughness = l < 0.08 ? 0.7 : 0.45; m.color.multiplyScalar(0.8); }
    return m;
  }
  if ((p.darkenMetal || p.roughMin) && m.metalnessMap && m.map) {
    const base = canvasOf(m.map.image), mr = canvasOf(m.metalnessMap.image);
    const W = base.width, H = base.height; const mr2 = document.createElement('canvas'); mr2.width = W; mr2.height = H; mr2.getContext('2d').drawImage(mr, 0, 0, W, H);
    const bd = base.getContext('2d').getImageData(0, 0, W, H), md = mr2.getContext('2d').getImageData(0, 0, W, H);
    for (let i = 0; i < bd.data.length; i += 4) {
      const metal = md.data[i + 2] / 255;
      if (p.darkenMetal && metal > 0.4) { const k = 1 - (1 - p.darkenMetal) * metal; bd.data[i] *= k; bd.data[i + 1] *= k; bd.data[i + 2] *= k; }
      if (p.roughMin) md.data[i + 1] = 255 * (p.roughMin + (1 - p.roughMin) * md.data[i + 1] / 255);
    }
    base.getContext('2d').putImageData(bd, 0, 0); mr2.getContext('2d').putImageData(md, 0, 0);
    const nb = new THREE.CanvasTexture(base); nb.flipY = false; nb.colorSpace = THREE.SRGBColorSpace; m.map = nb;
    const nm = new THREE.CanvasTexture(mr2); nm.flipY = false; m.metalnessMap = m.roughnessMap = nm;
  }
  return m;
}
window.finalize = async (key) => {
  const r = await normalize(key); const p = PARAM[key];
  const meshes = bakeMeshes(r.root);
  const off = new THREE.Vector3(0, BORE_Y - p.bore, -p.trig);
  for (const m of meshes) m.geometry.translate(off.x, off.y, off.z);
  const mats = new Map(); for (const m of meshes) { if (!mats.has(m.material)) mats.set(m.material, fixMaterial(m.material, p, key)); m.material = mats.get(m.material); }
  const out = new THREE.Group(); out.name = 'gun_' + key;
  const body = new THREE.Group(); body.name = 'body'; out.add(body);
  const grp = (name, list) => { const g = new THREE.Group(); g.name = name; out.add(g); for (const m of list) g.add(m); return g; };
  const take = names => { const L = []; for (const n of names || []) { const i = meshes.findIndex(m => m.name === n); if (i >= 0) L.push(meshes.splice(i, 1)[0]); } return L; };
  const mag = take(p.magNodes), slide = take(p.slideNodes), pump = [];
  const reg = (spec, into) => { if (!spec) return; const b = new THREE.Box3(new THREE.Vector3().fromArray(spec.region[0]).add(off), new THREE.Vector3().fromArray(spec.region[1]).add(off)); for (const m of meshes) { const s = splitRegion(m, b); if (s) into.push(s); } };
  reg(p.mag, mag); reg(p.pump, pump);
  for (const m of meshes) body.add(m);
  if (mag.length) grp('mag', mag); if (slide.length) grp('slide', slide); if (pump.length) grp('pump', pump);
  out.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(out);
  // top-of-gun profile (max y every 2cm along z) — used to place sights, rails and hands
  const prof = {}; const v = new THREE.Vector3();
  out.traverse(o => { if (!o.isMesh) return; const P = o.geometry.attributes.position; const used = new Set(o.geometry.index ? o.geometry.index.array : []); for (const i of used) { v.fromBufferAttribute(P, i); const k = Math.round(v.z * 50); if (!(k in prof) || v.y > prof[k]) prof[k] = v.y; } });
  window._gun = out;
  return { bb: [bb.min.toArray().map(x => +x.toFixed(3)), bb.max.toArray().map(x => +x.toFixed(3))], muzzle: r.muzzle.clone().add(off).toArray().map(x => +x.toFixed(3)), parts: out.children.map(c => [c.name, c.children.length]), prof: Object.fromEntries(Object.entries(prof).sort((a, b) => a[0] - b[0]).map(([k, y]) => [(k / 50).toFixed(2), +y.toFixed(3)])) };
};
window.exportGun = async () => { const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js'); const buf = await new GLTFExporter().parseAsync(window._gun, { binary: true }); const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
