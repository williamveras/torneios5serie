"""Run the installed GoTrue image against the isolated test DB and a local SMTP sink.
Never forwards mail. The temporary container/fixtures are removed afterwards.
"""
import base64,functools,hashlib,hmac,http.server,json,os,socketserver,subprocess,threading,time,uuid
from email import policy
from email.parser import BytesParser
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit,quote,parse_qsl,urlencode
from urllib.request import Request,urlopen
from auth_language_templates import auth_environment
from communication_mail import CATALOG

def run(args):return subprocess.check_output(args,text=True,stderr=subprocess.PIPE)
def sql(s):return subprocess.run(['docker','exec','-i','supabase-db','psql','-X','-U','postgres','-d','torneios_safety_test','-qAt','-v','ON_ERROR_STOP=1'],input=s,text=True,capture_output=True,check=True).stdout.strip()
info=json.loads(run(['docker','inspect','supabase-auth']))[0]
env=dict(x.split('=',1) for x in info['Config']['Env'])
network=next(iter(info['NetworkSettings']['Networks']))
net=json.loads(run(['docker','network','inspect',network]))[0]
gateway=net['IPAM']['Config'][0]['Gateway']
db=urlsplit(env['GOTRUE_DB_DATABASE_URL'])
# The restored test database is owned by postgres, unlike production Auth tables.
db_info=json.loads(run(['docker','inspect','supabase-db']))[0]
db_env=dict(x.split('=',1) for x in db_info['Config']['Env'])
db_query=dict(parse_qsl(db.query));db_query['search_path']='auth'
env['GOTRUE_DB_DATABASE_URL']=urlunsplit(db._replace(netloc='postgres:'+quote(db_env['POSTGRES_PASSWORD'],safe='')+'@'+db.hostname+':'+str(db.port or 5432),path='/torneios_safety_test',query=urlencode(db_query)))
assert urlsplit(env['GOTRUE_DB_DATABASE_URL']).path=='/torneios_safety_test'
env.update(auth_environment('https://torneios.vini10.com','Torneios Tropa do Víni'))
for k in list(env):
 if k.startswith('GOTRUE_MAILER_TEMPLATES_'):env[k]='http://'+gateway+':19089/'+env[k].rsplit('/',1)[1]
env.update(GOTRUE_SMTP_HOST=gateway,GOTRUE_SMTP_PORT='1587',GOTRUE_SMTP_USER='',GOTRUE_SMTP_PASS='',GOTRUE_SMTP_MAX_FREQUENCY='1s',GOTRUE_RATE_LIMIT_EMAIL_SENT='100',GOTRUE_SITE_URL='https://torneios.vini10.com')
messages=[]
class Sink(socketserver.StreamRequestHandler):
 def handle(self):
  self.wfile.write(b'220 test sink\r\n')
  while True:
   line=self.rfile.readline()
   if not line:return
   command=line.split(b' ',1)[0].strip().upper()
   if command in (b'EHLO',b'HELO'):self.wfile.write(b'250-test sink\r\n250 SIZE 1048576\r\n')
   elif command==b'DATA':
    self.wfile.write(b'354 send data\r\n');data=b''
    while True:
     part=self.rfile.readline()
     if part in (b'.\r\n',b''):break
     data+=part[1:] if part.startswith(b'..') else part
    messages.append(BytesParser(policy=policy.default).parsebytes(data));self.wfile.write(b'250 captured\r\n')
   elif command==b'QUIT':self.wfile.write(b'221 bye\r\n');return
   else:self.wfile.write(b'250 ok\r\n')
class HTTP(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
smtp=socketserver.ThreadingTCPServer((gateway,1587),Sink)
http=http.server.ThreadingHTTPServer((gateway,19089),functools.partial(HTTP,directory=str(Path(__file__).resolve().parents[1]/'public'/'auth-emails')))
for server in (smtp,http):threading.Thread(target=server.serve_forever,daemon=True).start()
def encoded(x):return base64.urlsafe_b64encode(json.dumps(x,separators=(',',':')).encode()).rstrip(b'=').decode()
payload=encoded({'alg':'HS256','typ':'JWT'})+'.'+encoded({'role':'service_role','exp':int(time.time())+900,'iss':'supabase'})
token=payload+'.'+base64.urlsafe_b64encode(hmac.new(env['GOTRUE_JWT_SECRET'].encode(),payload.encode(),hashlib.sha256).digest()).rstrip(b'=').decode()
def request(path,data):
 req=Request('http://127.0.0.1:19099'+path,data=json.dumps(data).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
 with urlopen(req,timeout=20) as r:return json.load(r)
name='torneios-mail-language-test';created=False;addresses=[]
env_file=Path('/root/torneios-mail-language-test.env')
try:
 fd=os.open(env_file,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
 with os.fdopen(fd,'w') as f:f.write('\n'.join(k+'='+v for k,v in env.items())+'\n')
 run(['docker','run','--detach','--name',name,'--network',network,'--env-file',str(env_file),'-p','127.0.0.1:19099:9999',info['Config']['Image']]);created=True
 for attempt in range(40):
  try:
   with urlopen('http://127.0.0.1:19099/health',timeout=2):break
  except Exception:time.sleep(.5)
 else:
  logs=subprocess.run(['docker','logs','--tail','5',name],capture_output=True,text=True)
  diagnostic=logs.stdout+logs.stderr
  for key,value in env.items():
   if value and any(word in key for word in ('SECRET','PASS','KEY','DATABASE_URL')):diagnostic=diagnostic.replace(value,'[redacted]')
  print(diagnostic[:2500])
  raise RuntimeError('Isolated Auth health check failed')
 for lang in CATALOG:
  address='language-'+uuid.uuid4().hex+'@safety.invalid';addresses.append(address)
  request('/admin/users',{'email':address,'email_confirm':True,'password':uuid.uuid4().hex+'A!9'})
  sql("SELECT public.set_communication_language(account_security.communication_context('"+address+"')->>'token','"+lang+"');")
  request('/recover',{'email':address})
  matched=[m for m in messages if address in str(m['To'])]
  assert len(matched)==1,'Recovery mail not captured'
  msg=matched[0];markup=msg.get_body(preferencelist=('html',)).get_content()
  assert CATALOG[lang]['recovery_title'] in str(msg['Subject']),'Subject not translated'
  assert '/email-language#auth:' in markup,'Preference link missing'
  assert CATALOG[lang]['recovery_action'] in markup,'Body not translated'
  assert 'Torneios Tropa do Víni' in markup,'Organization identity lost'
 print('Installed Auth image rendered five localized recovery emails into the local sink; no email left the VPS.')
finally:
 if created:subprocess.run(['docker','rm','-f',name],capture_output=True)
 if env_file.exists():env_file.unlink()
 for address in addresses:
  sql("DELETE FROM auth.users WHERE email='"+address+"';DELETE FROM account_security.communication_preferences WHERE email='"+address+"';DELETE FROM account_security.auth_language_links WHERE email='"+address+"';")
 for server in (smtp,http):server.shutdown();server.server_close()
