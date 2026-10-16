#!/usr/bin/env python3
import os,sys,pathlib,subprocess,json,datetime,uuid,fcntl,hashlib,time
from zoneinfo import ZoneInfo
os.umask(0o077)
root=pathlib.Path('/srv/wirtschaft')
acceptance=sys.argv[1:]==['--initial-acceptance']
fallback=sys.argv[1:]==['--fallback']
assert not sys.argv[1:] or acceptance or fallback
now=datetime.datetime.now(ZoneInfo('Europe/Madrid'))
if not acceptance and not (datetime.time(2,30)<=now.time().replace(tzinfo=None)<datetime.time(3,15)):raise SystemExit('outside confirmed administrative window')
lock=open(root/'run/producer.lock','a+')
deadline=time.monotonic()+10
while True:
 try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);break
 except BlockingIOError:
  if time.monotonic()>=deadline:
   if fallback:print('Own producer/preflight already active; no duplicate producer');raise SystemExit(0)
   raise SystemExit('own producer already active')
  time.sleep(.2)
e=dict(line.split('=',1) for line in (root/'config/release.env').read_text().splitlines() if line.strip() and not line.startswith('#'))
assert e['COMPOSE_PROJECT_NAME']=='wirtschaft-staging'
if fallback:
 try:
  m=json.loads((root/'evidence/latest-backup.json').read_text())
  age=(datetime.datetime.now(datetime.timezone.utc)-datetime.datetime.fromisoformat(m['createdAt'])).total_seconds()
  if m['verified'] is True and m['commit']==e['RELEASE_SHA'] and 0<=age<=2700 and pathlib.Path(m['file']).is_file():
   print('Fresh verified artifact exists; DST/failure fallback skipped');raise SystemExit(0)
 except (FileNotFoundError,KeyError,ValueError):pass
release=str(root/'releases'/e['RELEASE_SHA'])
env={**os.environ,**e}
dc=['docker','compose','--project-name','wirtschaft-staging','--env-file','/dev/null','-f',release+'/compose.staging.yaml','-f',release+'/compose.staging.traefik.yaml']
subprocess.run(['python3',str(root/'bin/backup_maintenance.py'),'capacity'],check=True,timeout=30)
running=set(subprocess.check_output(dc+['ps','--status','running','--services'],env=env,text=True).split())
assert 'importer' not in running,'active importer requires operator intervention'
resume=[s for s in ['api','worker'] if s in running]
stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8]
pending=pathlib.Path('/var/backups/wirtschaft/pending')/(stamp+'.wbackup')
ready=pathlib.Path(e['BACKUP_DIR'])/pending.name
log=root/'evidence'/('producer-'+stamp+'.log')
with open(log,'x') as out:
 def call(args):subprocess.run(args,env=env,stdout=out,stderr=subprocess.STDOUT,check=True,timeout=650)
 try:
  if resume:call(dc+['stop','--timeout','30']+resume)
  call(['python3',str(root/'bin/wirtschaft-operator.py'),'backup',str(pending)])
  call(['python3',str(root/'bin/wirtschaft-operator.py'),'verify-backup',str(pending)])
 finally:
  if resume:call(dc+['up','-d','--no-deps','--wait','--wait-timeout','120']+resume)
 if not acceptance:
  completed=datetime.datetime.now(ZoneInfo('Europe/Madrid')).time().replace(tzinfo=None)
  assert datetime.time(2,30)<=completed<datetime.time(3,15),'confirmed window elapsed; do not publish'
 with open(pending,'rb') as archive:
  digest=hashlib.file_digest(archive,'sha256').hexdigest()
 os.link(pending,ready)
 dfd=os.open(ready.parent,os.O_RDONLY);os.fsync(dfd);os.close(dfd)
 pending.unlink()
 meta={'file':str(ready),'sha256':digest,'commit':e['RELEASE_SHA'],'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'verified':True,'mode':'stopped-own-writers-exported-mvcc','resumedServices':resume}
 temp=root/'evidence'/('latest-'+uuid.uuid4().hex+'.tmp')
 with open(temp,'x') as f:json.dump(meta,f);f.flush();os.fsync(f.fileno())
 os.replace(temp,root/'evidence/latest-backup.json')
print(json.dumps({'produced':ready.name,'sha256':digest,'resumedServices':resume}))
