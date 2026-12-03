"""Send private tournament announcements through Resend with stable retry keys."""
import argparse
import html
import json
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from communication_mail import BASES, CATALOG, preference_url
from translation_worker import literal, sql

ROOT = Path('/opt/torneios-supabase')
TRANSLATOR = Path('/opt/torneios-translation/translation_worker.py')

def translate(text, language):
    if language == 'pt':
        return text
    result = subprocess.run([str(TRANSLATOR.parent / 'venv/bin/python'), str(TRANSLATOR), '--translate', language],
                            input=text, text=True, capture_output=True, timeout=150, check=True)
    return json.loads(result.stdout)

def build_payload(row, ctx, translated):
    language = ctx['language']
    subject, body = translated
    caption = CATALOG[language]['language_link'] + ' — Português · English · Español · Français · Italiano'
    base = row['base'] if row['base'] in BASES else BASES[0]
    preferences = preference_url(base, ctx)
    brand = row['brand']
    markup = f'<p>{html.escape(row["tournament"])}</p><p>{html.escape(body).replace(chr(10), "<br>")}</p>'
    markup += f'<p><a href="{html.escape(preferences, quote=True)}">{html.escape(caption)}</a></p>'
    return {
        'from': f'{brand} <{row["sender"] or "comunicacoes@5serie.net"}>',
        'to': [row['email']],
        'subject': subject,
        'text': f'{row["tournament"]}\n\n{body}\n\n{caption}: {preferences}',
        'html': f'<html lang="{language}"><body>{markup}</body></html>',
    }

def deliver(payload, key, message_id):
    request = Request('https://api.resend.com/emails', data=json.dumps(payload).encode(), headers={
        'Authorization': 'Bearer ' + key,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'tournament-announcement/' + message_id,
        'User-Agent': 'Torneios-Informes/1.0',
    })
    with urlopen(request, timeout=20) as response:
        if not json.load(response).get('id'):
            raise RuntimeError('No acceptance ID returned')

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    rows = json.loads(sql("""
        SELECT coalesce(jsonb_agg(to_jsonb(batch)), '[]') FROM (
          SELECT m.id,m.email,m.language,m.payload,m.attempts,a.id AS announcement_id,a.subject,a.body,
           t.nome AS tournament,coalesce(o.email_from_name,o.nome,'Torneios') AS brand,o.email_from_email AS sender,
           o.public_base_url AS base,o.resend_secret_name AS secret_name
          FROM tournament_security.announcement_mail m JOIN tournament_security.announcements a ON a.id=m.announcement_id
          JOIN public.tournaments t ON t.id=a.tournament_id LEFT JOIN public.organizations o ON o.id=t.organization_id
          WHERE m.status='pending' AND m.next_attempt<=now() ORDER BY m.next_attempt,m.id LIMIT 50
        ) batch
    """))
    if args.dry_run:
        print(f'Queued announcements ready: {len(rows)}')
        return
    # Resend keeps retry keys for 24 hours. Stop uncertain retries before that window closes.
    sql("""UPDATE tournament_security.announcement_mail SET status='failed',payload=NULL
           WHERE status='pending' AND first_attempt < now()-interval '23 hours';""")
    env = dict(line.split('=', 1) for line in (ROOT / '.env').read_text().splitlines() if '=' in line and not line.startswith('#'))
    translation_cache = {}
    for row in rows:
        identifier = literal(row['id']) + '::uuid'
        try:
            payload = row['payload']
            if not payload:
                ctx = json.loads(sql(f"SELECT account_security.communication_context({literal(row['email'])},{literal(row['language'])});"))
                cache_key = (row['announcement_id'], ctx['language'])
                if cache_key not in translation_cache:
                    language = ctx['language']
                    subject = ' '.join(translate(row['subject'], language).split())[:220]
                    body = translate(row['body'], language)
                    translation_cache[cache_key] = (subject, body)
                payload = build_payload(row, ctx, translation_cache[cache_key])
                sql(f"UPDATE tournament_security.announcement_mail SET payload={literal(json.dumps(payload))}::jsonb, first_attempt=now() WHERE id={identifier};")
            key = env[row['secret_name'] or 'RESEND_API_KEY'].strip().strip('"')
            deliver(payload, key, row['id'])
            sql(f"UPDATE tournament_security.announcement_mail SET status='sent', payload=NULL WHERE id={identifier};")
            time.sleep(0.6)
        except Exception as error:
            permanent = isinstance(error, HTTPError) and 400 <= error.code < 500 and error.code not in (408, 409, 429)
            status = 'failed' if permanent or row['attempts'] >= 4 else 'pending'
            clear_payload = ', payload=NULL' if status == 'failed' else ''
            sql(f"UPDATE tournament_security.announcement_mail SET status='{status}', attempts=attempts+1, next_attempt=now()+interval '5 minutes'{clear_payload} WHERE id={identifier};")
            reason = f'HTTP {error.code}' if isinstance(error, HTTPError) else type(error).__name__
            print(f"Announcement recipient {row['id']}: {reason} ({status})")

if __name__ == '__main__':
    main()
