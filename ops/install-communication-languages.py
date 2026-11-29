"""Install after applying the migration and deploying all frontends. No email sent."""
import datetime,json,shutil,subprocess,re
from pathlib import Path
from auth_language_templates import auth_environment

root=Path('/opt/torneios-supabase')
source=Path(__file__).resolve().parent
backup=Path('/root/torneios-backups')/('communication-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
backup.mkdir(mode=0o700)
workers=['communication_mail.py','email_languages.json','approval_notifier.py','organization_invite_notifier.py','reminder_scheduler.py']
for name in workers:
    if (root/name).exists():shutil.copy2(root/name,backup/name)
    staged=root/(name+'.next')
    shutil.copy2(source/name,staged);staged.chmod(0o600);staged.replace(root/name)
compose=root/'docker-compose.yml'
shutil.copy2(compose,backup/'docker-compose.yml');(backup/'docker-compose.yml').chmod(0o600)
text=compose.read_text()
marker='      GOTRUE_MAILER_URLPATHS_RECOVERY:'
assert marker in text
for key,value in auth_environment('https://torneios.5serie.net','Torneios').items():
    line='      '+key+': '+json.dumps(value,ensure_ascii=False)
    pattern=r'^      '+re.escape(key)+r':.*$'
    if re.search(pattern,text,re.M):text=re.sub(pattern,lambda m:line,text,flags=re.M)
    else:text=text.replace(marker,line+'\n'+marker,1)
compose.write_text(text)
subprocess.run(['docker','compose','up','-d','--no-deps','--wait','--wait-timeout','60','auth'],cwd=root,check=True)
vini=Path('/opt/torneios-vini-auth/compose.json')
shutil.copy2(vini,backup/'vini-compose.json');(backup/'vini-compose.json').chmod(0o600)
cfg=json.loads(vini.read_text())
cfg['services']['auth']['environment'].update(auth_environment('https://torneios.vini10.com','Torneios Tropa do Víni'))
vini.write_text(json.dumps(cfg,ensure_ascii=False,indent=2));vini.chmod(0o600)
subprocess.run(['docker','compose','-f',str(vini),'up','-d','--no-deps','--wait','--wait-timeout','60','auth'],check=True)
print('Communication languages installed. Protected backup:',backup)
