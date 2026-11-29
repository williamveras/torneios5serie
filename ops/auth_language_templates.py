"""Generate GoTrue templates from the same reviewed mail catalog."""
import html
from pathlib import Path
from communication_mail import CATALOG

KINDS = ('confirmation', 'recovery', 'invite', 'magic_link', 'email_change')
def conditional(values):
    result=''
    for i,lang in enumerate(('en','es','fr','it')):
        result += '{{ ' + ('if' if i==0 else 'else if') + ' eq .Data.communication_language "' + lang + '" }}' + values[lang]
    return result + '{{ else }}' + values['pt'] + '{{ end }}'

def subject(kind, brand):
    return conditional({lang:c[kind+'_title'] for lang,c in CATALOG.items()}) + ' — ' + brand

def body(kind):
    bodies={}
    for lang,c in CATALOG.items():
        # Auth invites create/verify an account; organization invites use the worker.
        text=c['confirmation_text'] if kind=='invite' else c[kind+'_text']
        action=c['confirmation_action'] if kind=='invite' else c[kind+'_action']
        bodies[lang]='<h2>'+html.escape(c[kind+'_title'])+'</h2><p>'+html.escape(text)+'</p><p><a href="{{ .ConfirmationURL }}">'+html.escape(action)+'</a></p><p style="overflow-wrap:anywhere">{{ .ConfirmationURL }}</p><hr><p><a href="{{ .SiteURL }}/email-language#auth:{{ .TokenHash }}">'+html.escape(c['language_link'])+' — Português · English · Español · Français · Italiano</a></p><p>'+html.escape(c['notice'])+'</p>'
    return '<!doctype html><html><meta charset="utf-8"><body style="font-family:Arial,sans-serif;line-height:1.6;padding:24px">'+conditional(bodies)+'<p>{{ if eq .SiteURL "https://torneios.vini10.com" }}Torneios Tropa do Víni{{ else }}Torneios{{ end }}</p></body></html>\n'

def auth_environment(base, brand):
    env={}
    for kind in KINDS:
        env['GOTRUE_MAILER_TEMPLATES_'+kind.upper()]=base+'/auth-emails/localized-'+kind+'.html'
        env['GOTRUE_MAILER_SUBJECTS_'+kind.upper()]=subject(kind,brand)
    return env

if __name__=='__main__':
    target=Path(__file__).resolve().parents[1]/'public'/'auth-emails'
    for kind in KINDS:(target/('localized-'+kind+'.html')).write_text(body(kind),encoding='utf-8')
    print('Generated localized authentication templates.')
