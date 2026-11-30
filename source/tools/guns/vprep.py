import sys, json, subprocess, time, base64
from playwright.sync_api import sync_playwright
srv = subprocess.Popen(['python3', '-m', 'http.server', '8767'], cwd='/home/claude/guns', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    for k in sys.argv[1].split(','):
      pg = b.new_page(viewport={'width': 1200, 'height': 700})
      pg.on('pageerror', lambda e: print('PAGEERR', e))
      pg.goto('http://localhost:8767/lab.html'); pg.wait_for_function('window.ready === true', timeout=60000)
      r = pg.evaluate('(k)=>prepVehicle(k)', k); print(k, json.dumps(r))
      pg.evaluate("()=>{ const g=window._veh; views(g,[{dir:[0,0.25,1]},{dir:[1,0.3,0]},{dir:[0,1,0.001]},{dir:[1,0.6,1]}],{cols:2,axes:2}); }")
      pg.screenshot(path=f'vp_{k}.png')
      open(f'veh_{k}_raw.glb', 'wb').write(base64.b64decode(pg.evaluate('()=>exportVeh()')))
      pg.close()
    b.close()
finally:
  srv.kill()
