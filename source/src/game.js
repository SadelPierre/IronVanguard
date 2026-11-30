// Game controller: level lifecycle, combat resolution, grenades, objectives
import { preloadVehicles } from './scenery.js';
import * as THREE from 'three';
import { World } from './world.js';
import { Effects } from './effects.js';
import { Player } from './player.js';
import { EnemyManager, DIFFICULTY } from './enemies.js';
import { updateSun } from './env.js';
import { audio } from './audio.js';
import { LEVELS, seedLevel } from './levels.js';
import { Pickups } from './pickups.js';
import { Weather } from './weather.js';
import { Gunship } from './gunship.js';
import { Cutscene } from './cutscene.js';
import { TDM } from './tdm.js';
import { keyName } from './input.js';
import { campaign, CAST } from './campaign.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export class Game {
  constructor(engine, input, hud, ui, settings) {
    this.engine = engine; this.input = input; this.hud = hud; this.ui = ui; this.settings = settings;
    this.state = 'menu'; this.time = 0; this.paused = false;
    this.grenades = []; this.interactables = []; this.objectives = []; this.objIdx = 0;
    hud.G = this;
  }

  async loadLevel(id, loadout, difficulty, onProgress = () => {}, save = null, mode = 'practice') {
    this.mode = mode; this.stopRadio?.();
    const def = LEVELS.find(l => l.id === id);
    this.levelDef = def; this.loadout = loadout;
    this.diff = DIFFICULTY[difficulty] || DIFFICULTY.regular; this.diffName = difficulty;
    this.disposeLevel();
    onProgress(0.05, 'Preparing battlefield');
    const scene = this.scene = new THREE.Scene();
    // fresh viewmodel scene (lights/env are per level)
    this.engine.vmScene = new THREE.Scene();
    this.world = new World(scene);
    this.effects = new Effects(scene, this.engine.vmScene);
    this.effects.world = this.world; this.effects.gore = this.settings.gore || 'full';
    this.effects.onShellBounce = p => { if (p.distanceTo(this.player.pos) < 6) audio.play('shell', { pos: p, vol: 0.25, rate: 1.6, reverb: 0 }); };
    this.enemies = new EnemyManager(this);
    this.player = new Player(this);
    this.grenades = []; this.interactables = []; this.objIdx = 0; this.time = 0; this.levelTime = 0;
    this.failed = false; this.completed = false; this.killCount = 0; this.godMode = false;
    this.level = { night: !!def.night, def };
    onProgress(0.15, 'Loading soldiers');
    await this.enemies.init(def.enemyWeapon || 'ak47');
    this.pickups = new Pickups(this); await this.pickups.init();
    this.enemies.onDeath = e => this.pickups.dropFrom(e);
    onProgress(0.3, 'Building ' + def.name);
    this._supplies = null;
    seedLevel(def.id);
    await preloadVehicles();
    const L = await def.build(this, onProgress);
    for (const sp of this._supplies || []) this.pickups.add('supply', sp);
    this.level = { ...this.level, ...L };
    this.objectives = L.objectives;
    this.world.buildNav(0.8);
    this.tdm = L.tdm ? new TDM(this, L.tdm) : null;
    onProgress(0.85, 'Issuing equipment');
    let lo = save && save.weapons ? { ...loadout, primary: save.weapons[0].id, secondary: save.weapons[1].id } : loadout;
    if (def.loadout && !(save && save.weapons)) lo = { ...lo, ...def.loadout, att: { ...lo.att, ...(def.loadout.att || {}) } };
    this.timeScale = 1; this.weather = null; this.gunship = null;
    await this.player.setLoadout(lo);
    this.player.loadout = loadout;
    this.spawnPoint = L.spawn.clone();
    this.player.spawn(this.world.findSafeSpot(L.spawn), L.spawnYaw || 0);
    this.saveData = save;
    if (L.weather) this.weather = new Weather(this, L.weather);
    if (L.gunship) { this.gunship = new Gunship(this, L.gunship); }
    this.engine.setScene(scene);
    this.engine.camera.fov = this.settings.fov; this.engine.camera.far = L.far || 1500; this.engine.camera.updateProjectionMatrix();
    // night extras
    if (def.night) {
      const fl = this.flashlight = new THREE.SpotLight(0xfff2dd, 0, 45, 0.42, 0.45, 1.6);
      fl.castShadow = this.engine.quality !== 'low'; fl.shadow.mapSize.set(1024, 1024); fl.shadow.bias = -0.0005;
      scene.add(fl); scene.add(fl.target);
    } else this.flashlight = null;
    // pre-compile shaders so first shots don't hitch
    onProgress(0.95, 'Compiling shaders');
    this.player.updateCamera(0.016);
    try { await this.engine.renderer.compileAsync(scene, this.engine.camera); } catch (e) {}
    this.engine.render(0.016);
    try {
      audio.setEnvironment(def.reverb || 'outdoor');
      audio.stopLoops();
      for (const [n, v] of def.ambience || []) audio.loop(n, v);
    } catch (e) { console.warn('audio setup failed', e); }
    // hidden dog tag (+1 life) — campaign only, once per campaign
    if (this.mode === 'campaign' && def.dogtag && !campaign.state?.tags?.includes(def.id)) this.pickups.add('dogtag', def.dogtag.clone());
    this.radioQueue = [];
    if (this.mode === 'campaign' && (!save || save.fresh)) this.ui.writeSave({ v: 1, fresh: true, levelId: def.id, levelName: def.name, difficulty: this.diffName, loadout: this.loadout, objIdx: 0, objText: 'Mission start', savedAt: Date.now() });
    if (save && !save.fresh) this.restore(save); else this.startObjective(0);
    this.state = 'playing';
    window.ivTrack?.('mission_start', { mission: def.id, mode: this.mode, difficulty: this.diffName });
    onProgress(1, 'Ready');
  }

  disposeLevel() {
    if (this.cutscene) { this.cutscene.done = true; this.hud.cinematic(false); this.cutscene = null; }
    this.engine.setDOF?.(false); this.camRoll = 0; this.tdm = null; if (this.enemies) this.enemies.tdm = false;
    this.controller?.dispose?.(); this.controller = null;
    this.weather?.dispose(); this.weather = null; this.breaches = []; this.gunship?.dispose(); this.gunship = null; this.timeScale = 1; clearTimeout(this._smT);
    if (this.enemies) this.enemies.clear();
    if (this.scene) {
      this.scene.traverse(o => { if (o.geometry && !o.isSkinnedMesh) o.geometry.dispose?.(); });
    }
    this.scene = null; this.sky = null; this.sun = null;
  }

  // ---------------------------------------------------------------- combat
  bullet(origin, dir, st, isPlayer) {
    if (isPlayer && st.scope) {
      // real ballistics for the sniper: drop + wind over the bullet's time of flight (zeroed at 100 m)
      const probe = this.world.raycast(origin, dir, 600), pe = this.enemies.raycast(origin, dir, probe ? probe.dist : 600);
      const dist = Math.min(pe ? pe.dist : 600, probe ? probe.dist : 600);
      const v = 820, t = dist / v, t0 = 100 / v;
      const drop = 0.5 * 9.81 * (t * t - t0 * t0 * (dist / 100));
      const wind = this.level.wind || null;
      const off = new THREE.Vector3(0, -drop, 0); if (wind) off.addScaledVector(wind, t * t * 2.2);
      dir = dir.clone().multiplyScalar(dist).add(off).normalize();
      this.lastShotRange = dist;
    }
    const wh = this.world.raycast(origin, dir, 600);
    const maxD = wh ? wh.dist : 600;
    const eh = this.enemies.raycast(origin, dir, maxD);
    if (eh) {
      const e = eh.enemy;
      if (e.hostage) { this.effects.blood(eh.point, dir); this.failMission('You shot the hostage.'); return { point: eh.point }; }
      const [r0, r1] = st.range, d = eh.dist;
      const fall = d <= r0 ? 1 : d >= r1 ? 0 : 1 - (d - r0) / (r1 - r0);
      let dmg = (st.damage[1] + (st.damage[0] - st.damage[1]) * fall) * (st.dmgMul || 1);
      const head = eh.part === 'head';
      dmg *= head ? st.head : eh.part === 'leg' || eh.part === 'arm' ? 0.8 : 1;
      const force = (st.pellets ? 7 : st.scope ? 9 : st.sound === 'magnum' ? 6 : 3.5) * (head ? 1.2 : 1);
      const killed = this.damageEnemy(e, dmg, head, dir, eh.point, null, { point: eh.point, force }, st.scope || st.pellets ? 1.6 : head ? 1.4 : 1);
      return { enemy: e, head, killed, point: eh.point };
    }
    if (wh) {
      this.effects.impact(wh.point, wh.normal, wh.mat);
      const m = wh.mat === 'metal' ? 'metal' : wh.mat === 'wood' ? 'wood' : ['dirt', 'sand', 'grass', 'ground'].includes(wh.mat) ? 'dirt' : 'concrete';
      if (wh.dist < 60) audio.play('hit_' + m, { pos: wh.point, vol: 0.45, reverb: 0.1 });
      const c = wh.collider;
      if (c.target && !c.down) { this.hitTarget(c); if (isPlayer) return { point: wh.point, target: true }; }
      if (c.explosive && !c.exploded) { c.hp -= st.damage[0]; if (c.hp <= 0) this.explodeProp(c, isPlayer); }
      return { point: wh.point };
    }
    return null;
  }

  damageEnemy(e, dmg, head, dir, point, label, hit = null, heavy = 1) {
    this.effects.blood(point, dir, heavy);
    audio.play('hit_flesh', { pos: point, vol: 0.7, reverb: 0 });
    const killed = e.takeDamage(dmg, dir, hit || { point, force: 3.5 });
    if (killed && !this.completed && !this.failed) {
      this.killCount++; this.player.stats.kills++; if (head) this.player.stats.headshots++;
      this.hud.killfeed(label || (head ? 'HEADSHOT' : 'KILL'), head || label ? 150 : 100);
      audio.play('kill', { vol: 0.35, reverb: 0 });
      if (this.player.perks.includes('scavenger')) this.player.refillAmmo(0.5);
      this.onEnemyKilled?.(e);
    }
    return killed;
  }

  alertEnemies(pos, radius, source) { this.enemies.alert(pos, radius, source); }

  hitTarget(c) {
    c.down = true; this.targetHits = (this.targetHits || 0) + 1; this.player.stats.targets = (this.player.stats.targets || 0) + 1;
    audio.play('hit_metal', { pos: c.mesh.position, vol: 0.9 });
    this.hud.hitmarker(false, true);
    c.noRay = true; c.noCollide = true;
    const m = c.mesh; m.userData.fall = 0;
    this.fallingTargets = this.fallingTargets || []; this.fallingTargets.push(m);
    this.onTargetHit?.(c);
  }

  explodeProp(c, byPlayer = true) {
    c.exploded = true; this.world.removeCollider(c);
    if (c.mesh) c.mesh.visible = false;
    this.explode(c.mesh ? c.mesh.position.clone() : c.min.clone().add(c.max).multiplyScalar(0.5), 'frag', byPlayer, 1.3);
  }

  spawnGrenade(type, pos, vel, byPlayer) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), new THREE.MeshStandardMaterial({ color: type === 'flash' ? 0x555a50 : type === 'smoke' ? 0x707a70 : type === 'c4' ? 0x6b6650 : 0x3b4530, roughness: 0.6, metalness: 0.4 }));
    body.scale.set(1, 1.25, 1); g.add(body);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.03, 8), new THREE.MeshStandardMaterial({ color: 0x777777, metalness: 1, roughness: 0.3 })); cap.position.y = 0.06; g.add(cap);
    g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.position.copy(pos); this.scene.add(g);
    this.grenades.push({ type, mesh: g, pos: pos.clone(), vel: vel.clone(), fuse: type === 'flash' ? 1.6 : type === 'smoke' ? 1.8 : type === 'c4' ? 2.5 : 3.0, byPlayer, stuck: false, bounces: 0 });
  }

  updateGrenades(dt) {
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.fuse -= dt;
      if (!g.stuck) {
        g.vel.y -= 20 * dt * 0.75;
        const step = g.vel.length() * dt;
        if (step > 0) {
          const dir = g.vel.clone().normalize();
          const hit = this.world.raycast(g.pos, dir, step + 0.05);
          if (hit) {
            g.pos.copy(hit.point).addScaledVector(hit.normal, 0.05);
            if (g.type === 'c4') { g.stuck = true; g.vel.set(0, 0, 0); }
            else {
              const vn = hit.normal.clone().multiplyScalar(g.vel.dot(hit.normal));
              g.vel.sub(vn.multiplyScalar(1.45)).multiplyScalar(0.55);
              if (g.bounces++ < 4 && g.vel.length() > 1) audio.play('bounce', { pos: g.pos, vol: 0.5 });
              if (hit.normal.y > 0.5 && g.vel.length() < 0.8) { g.vel.set(0, 0, 0); g.stuck = true; }
            }
          } else g.pos.addScaledVector(g.vel, dt);
        }
        g.mesh.position.copy(g.pos); g.mesh.rotation.x += dt * 8; g.mesh.rotation.z += dt * 5;
      }
      if (!g.byPlayer && g.pos.distanceTo(this.player.pos) < 9) this.hud.grenadeIndicator(g.pos);
      if (g.fuse <= 0) {
        this.scene.remove(g.mesh); this.grenades.splice(i, 1);
        this.explode(g.pos, g.type, g.byPlayer);
      }
    }
  }

  explode(pos, type, byPlayer, scale = 1) {
    const P = this.player;
    if (type === 'smoke') { this.effects.smokeGrenade(pos); audio.play('bounce', { pos, vol: 0.6, rate: 0.5 }); return; }
    if (type === 'flash') {
      audio.play('flashbang', { pos, vol: 1.2, reverb: 0.5 });
      this.effects.flashLight(pos.clone().add(V(0, 0.5, 0)), 300, 0xffffff, 0.15);
      for (let i = 0; i < 12; i++) this.effects.smoke.spawn(pos, V((Math.random() - 0.5) * 2, Math.random(), (Math.random() - 0.5) * 2), { life: 2.5, size: 1, grow: 1, color: [0.85, 0.85, 0.85], alpha: 0.35, drag: 1.5, fade: 2 });
      this.enemies.flash(pos, 16);
      const eye = P.eyePos(V()); const d = eye.distanceTo(pos);
      if (d < 18 && this.world.lineOfSight(eye, pos.clone().add(V(0, 0.2, 0)))) {
        const facing = P.forward(V()).dot(pos.clone().sub(eye).normalize());
        const amt = (1 - d / 18) * (facing > 0.3 ? 1 : 0.45);
        P.flash = Math.max(P.flash, amt * 1.6); audio.play('tinnitus', { vol: amt * 0.5, reverb: 0 }); this.muffleT = amt * 4;
      }
      this.alertEnemies(pos, 30);
      if (this.level.onExplosion) this.level.onExplosion(pos, type, byPlayer);
      return;
    }
    this.effects.explosion(pos, scale);
    audio.play('explosion', { pos, vol: 2.0 * scale, reverb: 0.8, lowpass: Math.max(1500, 18000 - pos.distanceTo(P.pos) * 120) });
    const R = 8 * scale;
    for (const e of this.enemies.list) {
      if (!e.alive || (e.hostage && !this.hitHostages)) continue;
      if (e.friendly) { if (byPlayer && e.pos.distanceTo(pos) < 8 * scale * 0.8) this.onFriendlyFire?.(e); continue; }
      const d = e.pos.distanceTo(pos);
      // heavy gunship rounds (40mm/105mm) punch through the thin roofs of village houses
      const pierce = this.gunship && scale >= 0.55;
      if (d < R && (pierce || this.world.lineOfSight(pos.clone().add(V(0, 0.4, 0)), e.pos.clone().add(V(0, 1, 0))))) {
        const dmg = 160 * (1 - d / R) + 20;
        if (e.hostage) { this.failMission('The hostage was killed.'); continue; }
        this.effects.blood(e.pos.clone().add(V(0, 1, 0)), e.pos.clone().sub(pos).setY(0.3).normalize(), 1.6);
        if (e.takeDamage(dmg, e.pos.clone().sub(pos).normalize(), { explosion: true, force: 5 + 9 * (1 - d / R) }) && byPlayer && !this.completed && !this.failed) { this.killCount++; P.stats.kills++; this.hud.killfeed('GRENADE KILL', 100); this.onEnemyKilled?.(e); }
      }
    }
    const pd = P.pos.distanceTo(pos);
    if (pd < R && this.world.lineOfSight(pos.clone().add(V(0, 0.4, 0)), P.eyePos(V()))) P.damage(120 * (1 - pd / R) * (byPlayer ? 0.8 : 1), pos);
    P.shake = Math.min(1, P.shake + Math.max(0, 1 - pd / 30));
    if (pd < 12) this.muffleT = Math.max(this.muffleT || 0, (1 - pd / 12) * 2.5);
    // chain reactions
    for (const c of [...this.world.dynamic]) if (c.explosive && !c.exploded) {
      const cp = c.min.clone().add(c.max).multiplyScalar(0.5);
      if (cp.distanceTo(pos) < R * 0.7) { c.exploded = true; setTimeout(() => { c.exploded = false; this.explodeProp(c, byPlayer); }, 150 + Math.random() * 250); }
    }
    this.alertEnemies(pos, 50);
    if (this.level.onExplosion) this.level.onExplosion(pos, type, byPlayer);
  }

  // ---------------------------------------------------------------- objectives
  startObjective(i) {
    this.objIdx = i;
    const o = this.objectives[i];
    if (!o) { this.completeMission(); return; }
    o.t = 0; o.progress = 0;
    if (!this._restoring) for (const r of this.levelDef.radio || []) if (r.at === i) this.radio(r.who, r.text, r.delay || 0.6);
    o.onStart?.(this, o);
    if (o.type === 'interact') {
      this.interactables.push({ pos: o.pos, radius: o.radius || 2, label: o.label || 'Hold [F] to interact', time: o.time || 2.5, progress: 0, obj: o });
    }
    this.hud.setObjective(o.text, i > 0);
    if (i > 0) { audio.play('objective', { vol: 0.5, reverb: 0, bus: audio.music }); if (!this._restoring) this.saveCheckpoint(false); }
  }

  updateObjective(dt) {
    const o = this.objectives[this.objIdx]; if (!o) return;
    o.t += dt;
    let done = false;
    const P = this.player;
    switch (o.type) {
      case 'reach': done = Math.hypot(P.pos.x - o.pos.x, P.pos.z - o.pos.z) < (o.radius || 4) && (!o.cond || o.cond(this)); break;
      case 'kill': { const left = this.enemies.list.filter(e => e.alive && !e.hostage && !e.friendly && (!o.filter || o.filter(e))).length; o.left = left; done = left === 0; this.hud.setObjectiveCount(left > 0 ? `${left} remaining` : ''); break; }
      case 'interact': done = o.done; break;
      case 'survive': { const r = Math.max(0, o.time - o.t); this.hud.setObjectiveCount(`${Math.ceil(r)}s`); done = r <= 0 && (!o.cond || o.cond(this)); break; }
      case 'custom': done = o.check(this, dt, o); break;
    }
    if (done) { o.onComplete?.(this, o); this.hud.setObjectiveCount(''); this.startObjective(this.objIdx + 1); }
  }

  waypoint() {
    const o = this.objectives[this.objIdx]; if (!o) return null;
    if (o.waypoint === false) return null;
    if (o.pos) return o.pos;
    if (o.type === 'kill' && o.left !== undefined && o.left <= 3) {
      const e = this.enemies.list.find(e => e.alive && !e.hostage && !e.friendly && (!o.filter || o.filter(e)));
      return e ? e.pos.clone().add(V(0, 1.9, 0)) : null;
    }
    return o.waypointPos || null;
  }

  updateInteract(dt) {
    const P = this.player; let shown = null;
    for (let i = this.interactables.length - 1; i >= 0; i--) {
      const it = this.interactables[i];
      if (P.pos.distanceTo(it.pos) < it.radius + 0.5 && Math.abs(P.pos.y - it.pos.y) < 2) {
        shown = it;
        if (this.input.act('interact')) {
          if (it.progress === 0) audio.play('beep', { vol: 0.3 });
          it.progress += dt / it.time;
          if (it.progress >= 1) {
            this.interactables.splice(i, 1); audio.play('beep', { vol: 0.5, rate: 1.5 });
            if (it.obj) { it.obj.done = true; it.obj.onDone?.(this); } else it.onDone?.(this);
            shown = null;
          }
        } else it.progress = Math.max(0, it.progress - dt * 2);
      } else it.progress = 0;
    }
    this.hud.setInteract(shown ? shown.label.replace('[F]', '[' + keyName(this.input.binds.interact?.[0]) + ']') : null, shown ? shown.progress : 0);
    return !!shown;
  }

  // ---------------------------------------------------------------- save / load
  saveCheckpoint(manual) {
    if (this.mode !== 'campaign' || this.levelDef.noSave || this.failed || this.completed || !this.player.alive) return false;
    const P = this.player;
    const data = {
      v: 1, levelId: this.levelDef.id, levelName: this.levelDef.name, difficulty: this.diffName, loadout: this.loadout,
      objIdx: this.objIdx, objText: this.objectives[this.objIdx]?.text || '',
      pos: P.pos.toArray(), yaw: P.yaw, health: P.health,
      weapons: P.weapons.map(w => ({ id: w.id, ammo: w.ammo, reserve: w.reserve })), cur: P.cur,
      grenades: { ...P.grenades }, stats: { ...P.stats }, levelTime: this.levelTime,
      dead: this.enemies.list.map((e, i) => (!e.alive && !e.hostage ? i : -1)).filter(i => i >= 0),
      hostage: this.hostage ? { follow: this.hostage.follow, pos: this.hostage.pos.toArray() } : null,
      savedAt: Date.now(), manual: !!manual,
    };
    this.ui.writeSave(data);
    if (manual) this.hud.toast('GAME SAVED', 1.8); else this.hud.pickupMsg('CHECKPOINT SAVED');
    return true;
  }

  restore(sv) {
    this._restoring = true;
    const P = this.player;
    // replay completed objectives' side effects
    for (let k = 0; k < sv.objIdx && k < this.objectives.length; k++) {
      const o = this.objectives[k];
      if (o.type === 'interact') { o.done = true; try { o.onDone?.(this); } catch (e) {} }
      if (o.restore) o.restore(this);
    }
    this.startObjective(sv.objIdx);
    // enemies already killed
    for (const i of sv.dead || []) {
      const e = this.enemies.list[i]; if (!e || !e.alive) continue;
      e.alive = false; e.state = 'dead'; e.model.visible = false; if (e.rifle) e.rifle.visible = false;
    }
    if (sv.hostage && this.hostage) { this.hostage.follow = sv.hostage.follow; if (sv.pos) this.hostage.pos.fromArray(sv.pos).add(new THREE.Vector3(1.5, 0, 1.5)); }
    // player state
    if (sv.pos) P.pos.fromArray(sv.pos);
    else { const o = this.objectives[Math.max(0, sv.objIdx - 1)]; if (o?.pos) P.pos.set(o.pos.x, 0, o.pos.z); }
    if (sv.hostage?.follow && this.hostage && !sv.pos) this.hostage.pos.copy(P.pos).add(new THREE.Vector3(1.5, 0, 1.5));
    // never restore into solid geometry (or the harbour water)
    P.pos.copy(this.world.findSafeSpot(P.pos, this.spawnPoint)); P.vel.set(0, 0, 0); P.onGround = true;
    if (this.hostage && sv.hostage?.follow) this.hostage.pos.copy(this.world.findSafeSpot(this.hostage.pos, P.pos));
    P.yaw = sv.yaw || 0; P.health = Math.min(P.maxHealth, sv.health || P.maxHealth);
    sv.weapons?.forEach((w, i) => { if (P.weapons[i]) { P.weapons[i].ammo = w.ammo; P.weapons[i].reserve = w.reserve; } });
    if (sv.cur) { P.weapons[P.cur].model.group.visible = false; P.cur = sv.cur; P.weapons[P.cur].model.group.visible = true; }
    if (sv.grenades) P.grenades = { ...sv.grenades };
    if (sv.stats) P.stats = { ...P.stats, ...sv.stats };
    this.levelTime = sv.levelTime || 0;
    this._restoring = false;
    this.hud.toast(sv.manual ? 'SAVED GAME LOADED' : 'CHECKPOINT LOADED', 2);
  }

  // ---------------------------------------------------------------- breach & clear
  // door: { x, z, horiz (door spans x), zone } — builds a door in a 1.3 m doorway and an interact point outside it
  addBreach(o) {
    const M = new THREE.MeshStandardMaterial({ color: 0x5b4330, roughness: 0.7 });
    const g = new THREE.Group();
    const door = new THREE.Mesh(new THREE.BoxGeometry(o.horiz ? 1.28 : 0.07, 2.28, o.horiz ? 0.07 : 1.28), M); door.position.y = 1.14; door.castShadow = true; g.add(door);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.035), new THREE.MeshStandardMaterial({ color: 0x8a7a50, metalness: 1, roughness: 0.3 })); knob.position.set(o.horiz ? 0.5 : 0.06, 1.0, o.horiz ? 0.06 : 0.5); g.add(knob);
    g.position.set(o.x, 0, o.z); this.scene.add(g);
    const col = this.world.addCollider(new THREE.Vector3(o.x - (o.horiz ? 0.65 : 0.06), 0, o.z - (o.horiz ? 0.06 : 0.65)), new THREE.Vector3(o.x + (o.horiz ? 0.65 : 0.06), 2.3, o.z + (o.horiz ? 0.06 : 0.65)), 'wood');
    const b = { ...o, g, col, done: false };
    (this.breaches ||= []).push(b);
    this.interactables.push({ pos: new THREE.Vector3(o.x + (o.out?.[0] || 0), 0, o.z + (o.out?.[1] || 0)), radius: 1.8, label: 'Hold <b>[F]</b> to breach', time: 0.6, progress: 0, onDone: () => this.breach(b) });
    return b;
  }
  breach(b) {
    if (b.done) return; b.done = true;
    this.world.removeCollider(b.col);
    const P = this.player, dir = new THREE.Vector3(b.x - P.pos.x, 0, b.z - P.pos.z).normalize();
    b.vel = dir.clone().multiplyScalar(7).add(new THREE.Vector3(0, 2.5, 0)); b.spin = (Math.random() - 0.5) * 8;
    audio.play('explosion', { pos: b.g.position, vol: 0.6, rate: 1.6, reverb: 0.4 }); audio.play('hit_wood', { pos: b.g.position, vol: 1.2 });
    for (let i = 0; i < 14; i++) this.effects.dust.spawn(b.g.position.clone().add(new THREE.Vector3(0, 1 + Math.random(), 0)), dir.clone().multiplyScalar(3 + Math.random() * 3).add(new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 2, (Math.random() - 0.5) * 2)), { life: 0.8, size: 0.06, color: [0.4, 0.3, 0.2], alpha: 1, grav: 9 });
    P.shake = Math.min(1, P.shake + 0.4);
    for (const e of this.enemies.list) if (e.alive && !e.friendly && (b.zone ? e.zone === b.zone : e.pos.distanceTo(b.g.position) < 9)) { e.stun = Math.max(e.stun, 0.9); e.state = 'combat'; e.awareness = 1; e.lastSeen = P.pos.clone(); e.lastSeenT = this.time; e.react = 0.6; }
    this.slowMo(2.6, 0.32); this.hud.toast('BREACH!', 1.2);
    b.onBreach?.(this);
  }
  updateBreaches(dt) {
    for (const b of this.breaches || []) if (b.vel) {
      b.vel.y -= 9.8 * dt; b.g.position.addScaledVector(b.vel, dt); b.g.rotation.x += b.spin * dt * 0.3; b.g.rotation.z += b.spin * dt;
      if (b.g.position.y < 0) { b.g.position.y = 0; b.vel = null; b.g.rotation.set(Math.PI / 2 * (Math.random() < 0.5 ? 1 : -1), b.g.rotation.y, 0); }
    }
  }
  slowMo(realSeconds, scale) {
    this.timeScale = scale; clearTimeout(this._smT);
    if (audio.ctx) audio.sfx.gain.setTargetAtTime(0.6, audio.ctx.currentTime, 0.05);
    this._smT = setTimeout(() => { this.timeScale = 1; if (audio.ctx) audio.sfx.gain.setTargetAtTime(1, audio.ctx.currentTime, 0.2); }, realSeconds * 1000);
  }

  // ---------------------------------------------------------------- story radio
  radio(who, text, delay = 0) {
    const t = setTimeout(async () => {
      if (this.state !== 'playing' || this.failed) return;
      const c = CAST[who] || { name: who };
      const r = this.settings.voices !== false ? await audio.speak(text, who) : false;
      if (r) { const t2 = setTimeout(() => this.hud.radio(c.name, text, who, r.duration), r.start * 1000); this._radioTimers.push(t2); }
      else { this.hud.radio(c.name, text, who); audio.play('beep', { vol: 0.25, rate: 0.8, reverb: 0 }); }
    }, delay * 1000);
    (this._radioTimers ||= []).push(t);
  }
  stopRadio() { for (const t of this._radioTimers || []) clearTimeout(t); this._radioTimers = []; audio.stopSpeech?.(); }

  collectDogTag() {
    if (this.mode !== 'campaign') return;
    const r = campaign.foundTag(this.levelDef.id);
    this.hud.toast(r ? 'DOG TAG FOUND: +1 LIFE' : 'DOG TAG FOUND (LIVES FULL)', 3);
    this.hud.setLives(campaign.state.lives, campaign.state.maxLives);
    audio.play('objective', { vol: 0.5, reverb: 0, bus: audio.music });
  }

  // ---------------------------------------------------------------- flow
  onPlayerDeath() {
    if (this.failed || this.completed) return;
    if (this.tdm) { this.tdm.onPlayerDeath(); return; }
    this.failMission(this.level.deathText || 'You were killed in action.');
  }

  failMission(reason) {
    if (this.failed || this.completed) return;
    this.failed = true; this.finalStats = this.summary(); this.stopRadio();
    window.ivTrack?.('mission_death', { mission: this.levelDef.id, mode: this.mode, reason, time: Math.round(this.levelTime) }); audio.play('fail', { vol: 0.6, reverb: 0, bus: audio.music });
    this.player.alive = false;
    setTimeout(() => { this.state = 'over'; this.input.unlock(); this.ui.missionFailed(reason, this.finalStats, this.mode); }, 2600);
  }

  completeMission() {
    if (this.completed || this.failed) return;
    this.completed = true; this.finalStats = this.summary();
    window.ivTrack?.('mission_complete', { mission: this.levelDef.id, mode: this.mode, difficulty: this.diffName, time: Math.round(this.levelTime), kills: this.player.stats.kills });
    audio.play('objective', { vol: 0.7, reverb: 0, bus: audio.music });
    this.hud.setObjective('MISSION COMPLETE', true);
    const finish = ms => setTimeout(() => { this.state = 'over'; this.input.unlock(); this.ui.missionComplete(this.finalStats, this.mode); }, ms);
    const outro = typeof this.level.outro === 'function' ? this.level.outro(this) : this.level.outro;
    if (outro) { const def = this.levelDef; setTimeout(() => { if (this.state === 'playing' && this.levelDef === def) this.playCutscene(outro, () => finish(400)); else if (this.levelDef === def) finish(0); }, 1400); }
    else finish(2500);
  }

  // cinematic camera sequence; gameplay (player input, objectives) pauses while it runs
  playCutscene(def, onDone) {
    this.cutscene?.end();
    this.cutscene = new Cutscene(this, def, onDone);
  }

  summary() {
    const s = this.player.stats;
    return { time: this.levelTime, kills: s.kills, targets: s.targets || 0, shots: s.shots, hits: s.hits, headshots: s.headshots, acc: s.shots ? Math.min(100, Math.round(s.hits / s.shots * 100)) : 0, level: this.levelDef, difficulty: this.diff.name, ending: this.ending || null };
  }

  update(dt) {
    if (this.state !== 'playing' || this.paused) return;
    this.time += dt; this.levelTime += dt;
    const input = this.input;
    const ctl = this.cutscene || this.controller || this.gunship;
    if (ctl) ctl.update(dt, input); else this.player.update(dt, input);
    if (this.cutscene && !this.cutscene.live) this.enemies.animate(dt); else this.enemies.update(dt);
    if (this.tdm && !this.cutscene) this.tdm.update(dt);
    this.updateGrenades(dt);
    if (!this.failed && !this.completed && !this.cutscene) { this.updateObjective(dt); const shown = this.updateInteract(dt); this.pickups.update(dt, shown); }
    this.level.update?.(this, dt);
    this.weather?.update(dt);
    this.updateBreaches(dt);
    // falling targets
    if (this.fallingTargets) for (const m of this.fallingTargets) { if (m.userData.fall < 1) { m.userData.fall = Math.min(1, m.userData.fall + dt * 4); m.rotation.x = -m.userData.fall * Math.PI / 2 * 0.95; } }
    const cam = this.engine.camera;
    this.effects.update(dt, cam);
    updateSun(this);
    audio.setListener(cam);
    this.muffleT = Math.max(0, (this.muffleT || 0) - dt);
    audio.setMuffle(Math.min(1, this.muffleT / 2));
    // flashlight
    if (this.flashlight) {
      const f = this.flashlight; f.intensity = this.player.flashlightOn ? 60 : 0;
      f.position.copy(cam.position).add(V(0.15, -0.15, 0).applyQuaternion(cam.quaternion));
      f.target.position.copy(cam.position).add(this.player.forward(V()).multiplyScalar(10)); f.target.updateMatrixWorld();
    }
    // post fx
    const gr = this.engine.grade.uniforms, P = this.player;
    gr.damage.value = Math.max(P.damageFlash * 0.8, 1 - P.health / P.maxHealth) * (P.alive ? 1 : 1);
    gr.flash.value = Math.min(1, P.flash);
    gr.aberr.value = P.damageFlash * 1.5 + P.shake * 0.6;
    gr.nvg.value = P.nvg ? 1 : 0;
    const G = this.grade || {};
    gr.vignette.value = (G.vignette ?? 0.35) + (P.w?.st.scope && P.ads > 0.9 ? 0 : 0);
    gr.contrast.value = G.contrast ?? 1.06; gr.saturation.value = (G.saturation ?? 1.0) * (P.alive ? 1 : 0.3);
    gr.tint.value.set(G.tint ?? 0xffffff);
    if (P.nvg) this.engine.renderer.toneMappingExposure = (this.level.exposure || 1) * 2.2; else this.engine.renderer.toneMappingExposure = this.level.exposure || 1;
    this.hud.update(dt);
  }
}
