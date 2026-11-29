import { NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
const io = new NodeIO();
const doc = await io.read('/home/claude/chars/swat_raw.glb');
let n = 0;
for (const t of doc.getRoot().listTextures()) {
  const img = t.getImage(); const meta = await sharp(img).metadata();
  if (meta.width !== 1024) continue;
  const { data, info } = await sharp(img).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // is this the body colour map? sample a blue fabric pixel
  const px = (x, y) => { const i = (y * info.width + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  const s = px(560, 120); if (!(s[2] > s[0] * 1.2 && s[2] < 160)) continue; // colour map only (normal maps are ~255 blue)
  // erase the light lettering on the vest back (x 760-820, y 655-780 in 1024 space)
  for (let y = 658; y < 780; y++) {
    const ref = [0, 0, 0]; for (let x = 814; x < 821; x++) { const r = px(x, y); ref[0] += r[0] / 7; ref[1] += r[1] / 7; ref[2] += r[2] / 7; }
    for (let x = 779; x < 812; x++) { const i = (y * info.width + x) * 4; const l = (data[i] + data[i + 1] + data[i + 2]) / 3; const rl = (ref[0] + ref[1] + ref[2]) / 3;
      if (Math.abs(l - rl) > 6 || x > 779) { const n = (Math.random() - 0.5) * 6; data[i] = ref[0] + n; data[i + 1] = ref[1] + n; data[i + 2] = ref[2] + n; } }
  }
  t.setImage(await sharp(data, { raw: info }).png().toBuffer()); n++;
}
await io.write('/home/claude/chars/swat_fixed.glb', doc); console.log('fixed', n);
