"""Localized, deterministic email templates; never translates URLs or user names."""
import html
import json
import subprocess
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import urlencode

CATALOG = json.loads(Path(__file__).with_name('email_languages.json').read_text(encoding='utf-8'))
BASES = ('https://torneios.5serie.net', 'https://torneios.amizadevip.com.br', 'https://torneios.vini10.com')

def context(address, fallback=None):
    def literal(value):
        return 'NULL' if value is None else "'" + str(value).replace("'", "''") + "'"
    query = 'SELECT account_security.communication_context(' + literal(address) + ',' + literal(fallback) + ');'
    result = subprocess.run(['docker','exec','-i','supabase-db','psql','-X','-U','postgres','-d','postgres','-qAt','-v','ON_ERROR_STOP=1'], input=query, text=True, capture_output=True, check=True)
    return json.loads(result.stdout.strip())

def preference_url(base, ctx):
    if base not in BASES: base = BASES[0]
    return base + '/email-language#' + ctx['token']

def render(kind, language, *, brand, name='', tournament='', opponent='', when='', previous_when='', role='member', email='', url='', preferences=''):
    language = language if language in CATALOG else 'pt'
    c = CATALOG[language]
    if url and url.startswith(BASES):
        url += ('&' if '?' in url else '?') + urlencode({'lang': language})
    values = dict(name=name, tournament=tournament, opponent=opponent, when=when, previous_when=previous_when, role=c['role_admin' if role=='admin' else 'role_member'], email=email, brand=brand)
    title = c[kind + '_title']
    text = c[kind + '_text'].format(**values)
    action = c.get(kind + '_action', '')
    plain = title + '\n\n' + text
    body = '<h2>' + html.escape(title) + '</h2><p>' + html.escape(text).replace('\n','<br>') + '</p>'
    if url and action:
        plain += '\n\n' + action + ': ' + url
        body += '<p><a href="' + html.escape(url, quote=True) + '">' + html.escape(action) + '</a></p>'
    if preferences:
        # Native language names make the language chooser discoverable in any locale.
        caption = c['language_link'] + ' — Português · English · Español · Français · Italiano'
        plain += '\n\n' + caption + ': ' + preferences
        body += '<hr><p><a href="' + html.escape(preferences, quote=True) + '">' + html.escape(caption) + '</a></p>'
    plain += '\n\n' + c['notice'] + '\n\n' + brand
    body += '<p>' + html.escape(c['notice']) + '</p><p>' + html.escape(brand) + '</p>'
    return title + ' — ' + (tournament if kind in ('reminder', 'reschedule') else brand), plain, '<!doctype html><html lang="' + language + '"><body style="font-family:Arial,sans-serif;line-height:1.6;max-width:600px;padding:24px">' + body + '</body></html>'

def message(kind, ctx, *, sender, recipient, base, brand, **values):
    subject, plain, body = render(kind, ctx['language'], brand=brand, preferences=preference_url(base, ctx) if ctx.get('token') else '', **values)
    msg=EmailMessage(); msg['From']=sender; msg['To']=recipient; msg['Subject']=subject
    msg.set_content(plain); msg.add_alternative(body, subtype='html')
    return msg
