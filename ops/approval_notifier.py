#!/usr/bin/env python3
"""Deliver account approval notifications through Resend SMTP. No public endpoint."""
import argparse, fcntl, html, json, smtplib, ssl, subprocess, uuid
from email.message import EmailMessage
from pathlib import Path
from email.utils import formataddr, parseaddr
from communication_mail import context, message
ADMIN = 'williamveras2010@gmail.com'
BASE = 'https://torneios.5serie.net'
def sql(statement):
    result = subprocess.run(['docker','exec','-i','supabase-db','psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],input=statement,text=True,capture_output=True,check=True)
    return result.stdout.strip()
def compose(row, sender):
    brand=row.get('brand') or 'Torneios'
    base=row.get('base') or BASE
    if base not in ('https://torneios.vini10.com','https://torneios.amizadevip.com.br','https://torneios.5serie.net'):base=BASE
    sender=formataddr((brand,parseaddr(sender)[1]))
    decision=row['kind'];recipient=ADMIN if decision=='pending' else row['email']
    url=base+'/account-approvals?request='+row['user_id'] if decision=='pending' else base+'/auth' if decision=='approved' else ''
    msg=message(decision,row.get('communication') or {'language':'pt'},sender=sender,recipient=recipient,base=base,brand=brand,name=row['name'] or '',email=row['email'],url=url)
    msg['Message-ID']=f"<{row['id']}@torneios.5serie.net>"
    return msg

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--dry-run',action='store_true');args=parser.parse_args()
    lock=open('/run/torneios-approvals.lock','w')
    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:return
    env={}
    for line in Path('/opt/torneios-supabase/.env').read_text().splitlines():
        if '=' in line and not line.startswith('#'):
            key,value=line.split('=',1);env[key]=value.strip().strip('"')
    raw=sql("""SELECT coalesce(json_agg(x),'[]') FROM (
      SELECT q.id,q.user_id,q.kind,q.attempts,u.email,left(coalesce(u.raw_user_meta_data->>'nome',''),200) AS name, o.nome AS brand, o.public_base_url AS base
      FROM account_security.mail_queue q JOIN auth.users u ON u.id=q.user_id
      JOIN account_security.requests r ON r.user_id=q.user_id
      LEFT JOIN LATERAL (SELECT nome,public_base_url FROM public.organizations WHERE public_base_url=u.raw_user_meta_data->>'site_origin' AND public_base_url IN ('https://torneios.vini10.com','https://torneios.amizadevip.com.br','https://torneios.5serie.net') ORDER BY id LIMIT 1) o ON true
      WHERE q.sent_at IS NULL AND q.next_attempt<=now() AND q.attempts<10 AND u.email IS NOT NULL
      AND (q.kind<>'pending' OR r.status='pending') ORDER BY q.created_at LIMIT 25
    ) x;""")
    rows=json.loads(raw)
    if args.dry_run:print(f'Queued notifications ready: {len(rows)}');return
    for row in rows:
        identifier=str(uuid.UUID(row['id']))
        try:
            row['communication']=context(ADMIN if row['kind']=='pending' else row['email'])
            msg=compose(row,f"Torneios <{env['SMTP_ADMIN_EMAIL']}>")
            with smtplib.SMTP(env['SMTP_HOST'],int(env['SMTP_PORT']),timeout=30) as smtp:
                smtp.starttls(context=ssl.create_default_context());smtp.login(env['SMTP_USER'],env['SMTP_PASS']);smtp.send_message(msg)
            sql(f"UPDATE account_security.mail_queue SET sent_at=now(),attempts=attempts+1 WHERE id='{identifier}';")
            print('Notification delivered:',identifier,row['kind'])
        except Exception as error:
            sql(f"UPDATE account_security.mail_queue SET attempts=attempts+1,next_attempt=now()+make_interval(secs=>least(3600,60*power(2,attempts)::integer)) WHERE id='{identifier}';")
            print('Notification failed; retry scheduled:',identifier,type(error).__name__)
if __name__=='__main__':main()
