from pathlib import Path
import os, subprocess, shutil
r=Path('/data/projects/daoyou'); out=r/'output/npc-actors'; b=out/'build'; b.mkdir(exist_ok=True)
os.sched_setaffinity(0,{min(os.sched_getaffinity(0))})
env={**os.environ,'NODE_OPTIONS':'--max-old-space-size=1400'}
(b/'checks-passed.txt').unlink(missing_ok=True)
with (out/'build.log').open('w') as log:
 p=subprocess.run(['node','node_modules/typescript/bin/tsc','-b'],cwd=r,env=env,stdout=log,stderr=subprocess.STDOUT)
 print('TSC',p.returncode,flush=True)
 if p.returncode: print((out/'build.log').read_text()[-6000:]);raise SystemExit(1)
 for name in ['src','public']:shutil.copytree(r/name,b/name,dirs_exist_ok=True)
 for glob in ['vite*.ts','tsconfig*.json','package.json','index.html']:
  for f in r.glob(glob):shutil.copy2(f,b/f.name)
 if not (b/'node_modules').exists():(b/'node_modules').symlink_to(r/'node_modules',target_is_directory=True)
 for args in [['--mode','client','--outDir','client'],['--mode','server'],['--config','vite.battle-worker.config.ts'],['--config','vite.secret-realm-worker.config.ts']]:
  p=subprocess.run(['node',str(r/'node_modules/vite/bin/vite.js'),'build',*args],cwd=b,env=env,stdout=log,stderr=subprocess.STDOUT)
  print('BUILD',args,p.returncode,flush=True)
  if p.returncode:print((out/'build.log').read_text()[-6000:]);raise SystemExit(1)
(b/'checks-passed.txt').write_text('TypeScript and all four builds passed\n')
print('BUILD_COMPLETE',flush=True)
