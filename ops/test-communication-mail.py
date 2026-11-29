"""Exercise all supported mail variants without SMTP, real recipients or secrets."""
import html
from communication_mail import CATALOG, render, message
from auth_language_templates import body, subject, KINDS
from approval_notifier import compose as approval
from organization_invite_notifier import compose as invite

assert set(CATALOG)=={'pt','en','es','fr','it'}
for language,catalog in CATALOG.items():
    assert set(catalog)==set(CATALOG['pt'])
    for kind in ('reminder','pending','approved','rejected','invite'):
        title,plain,markup=render(kind,language,brand='Torneios Tropa do Víni',name='<Person>',tournament='Tournament & test',opponent='Player',when='2026-12-01 20:00',email='test@example.invalid',url='https://torneios.vini10.com/p/test',preferences='https://torneios.vini10.com/email-language#test')
        assert title.startswith(catalog[kind+'_title'])
        assert catalog['notice'] in plain
        assert html.escape(catalog['language_link']) in markup
        assert '/email-language#test' in plain and '/email-language#test' in markup
        assert '<Person>' not in markup
        assert 'Quinta Série' not in markup
        assert '{name}' not in plain and '{role}' not in plain
    for kind in KINDS:
        assert html.escape(catalog[kind+'_title']) in body(kind)
        assert catalog[kind+'_title'] in subject(kind,'Brand')
        assert '{{ .ConfirmationURL }}' in body(kind)
        assert '/email-language#auth:{{ .TokenHash }}' in body(kind)
    row={'id':'10000000-0000-0000-0000-000000000001','user_id':'10000000-0000-0000-0000-000000000002','name':'Test','email':'test@example.invalid','brand':'Torneios Tropa do Víni','base':'https://torneios.vini10.com','communication':{'language':language,'token':'test'}}
    for kind in ('pending','approved','rejected'):
        msg=approval(dict(row,kind=kind),'Torneios <test@example.invalid>')
        assert str(msg['Subject']).startswith(catalog[kind+'_title'])
        assert '/email-language#test' in msg.get_body(preferencelist=('plain',)).get_content()
    msg=invite(dict(row,role='member',organization_name=row['brand'],public_base_url=row['base']),'Torneios <test@example.invalid>')
    assert str(msg['Subject']).startswith(catalog['invite_title'])
print('Five languages verified across reminders, approvals, invitations and authentication templates; no messages sent.')
