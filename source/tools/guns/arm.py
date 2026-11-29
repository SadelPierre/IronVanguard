import sys, json, subprocess, time
from playwright.sync_api import sync_playwright
srv = subprocess.Popen(['python3', '-m', 'http.server', '8768'], cwd='/home/claude/chars', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
cfgs = json.loads(open(sys.argv[1]).read())
try:
  with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    pg = b.new_page(viewport={'width': 960, 'height': 540})
    pg.on('pageerror', lambda e: print('PAGEERR', e)); pg.on('console', lambda m: print('C', m.text[:300]) if m.type=='error' else None)
    pg.goto('http://localhost:8768/armlab.html'); pg.wait_for_function('window.ready === true', timeout=60000)
    for i, c in enumerate(cfgs):
      pg.evaluate('(c)=>pose(c.gun, c)', c); pg.screenshot(path=f'/tmp/arm{i}.png')
    b.close()
finally:
  srv.kill()
