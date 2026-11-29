import sys, json, subprocess, time, base64
from playwright.sync_api import sync_playwright
srv = subprocess.Popen(['python3', '-m', 'http.server', '8767'], cwd='/home/claude/guns', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
keys = sys.argv[1].split(',')
try:
  with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    for k in keys:
      pg = b.new_page(viewport={'width': 1200, 'height': 700})
      pg.on('pageerror', lambda e: print('PAGEERR', e))
      pg.goto('http://localhost:8767/lab.html'); pg.wait_for_function('window.ready === true', timeout=60000)
      r = pg.evaluate('(k)=>finalize(k)', k)
      print(k, json.dumps({x: r[x] for x in ['bb', 'muzzle', 'parts']}))
      json.dump(r, open(f'meta_{k}.json', 'w'))
      # render: side view, with moving parts offset to show the split
      pg.evaluate("""()=>{ const g=window._gun; const marks=[]; for(let z=-0.8;z<=0.4;z+=0.05) marks.push([[0,0.15,+z.toFixed(2)], Math.abs(z)<0.01?0xff0000:0x00ffff]); marks.push([[0,0.035,0],0xffff00]);
        const m=g.getObjectByName('mag'), s=g.getObjectByName('slide'), pu=g.getObjectByName('pump'); if(m) m.position.y-=0.06; if(s) s.position.z+=0.04; if(pu) pu.position.z+=0.06;
        views(g,[{dir:[1,0,0]},{dir:[1,0.5,-1.2]}],{cols:1,marks,mr:0.004}); if(m) m.position.y+=0.06; if(s) s.position.z-=0.04; if(pu) pu.position.z-=0.06; }""")
      pg.screenshot(path=f'f_{k}.png')
      open(f'gun_{k}_raw.glb', 'wb').write(base64.b64decode(pg.evaluate('()=>exportGun()')))
      pg.close()
    b.close()
finally:
  srv.kill()
