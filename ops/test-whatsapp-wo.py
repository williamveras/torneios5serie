"""Exercise the delivery loop without making network calls."""
from unittest.mock import patch
import whatsapp_match_reminders as app

notice = dict(notice_id="test", brand="Fixture", tournament="Cup", phone="mock", pix="fake-key")
for language in ("pt", "en", "es", "it", "fr"):
    for team in (True, False):
        text = app.message_text(dict(notice, language=language, is_team=team))
        for expected in ("W.O.", "R$ 10,00", "Leandro Batista", "fake-key", app.WHATSAPP_COPY[language]["footer"]):
            assert text.count(expected) == 1
        generic = app.message_text(dict(notice, language=language, is_team=team, pix=None))
        assert app.WO_CONTACT[language] in generic and "R$ 10,00" in generic
        assert not any(word in generic for word in ("Pix", "Leandro", "fake-key", "None"))

for response, expected in [({"status": "success", "response": True}, "accepted"), ({}, "failed"), (TimeoutError(), "uncertain")]:
    with patch.object(app, "connected", return_value=True), patch.object(app.time, "sleep"), \
            patch.object(app, "service_rpc", side_effect=[notice, None, None, None, None]) as rpc, \
            patch.object(app, "wpp", side_effect=[response]) as send:
        app.send_pending()
        send.assert_called_once()
        assert send.call_args.args[1]["phone"] == "mock"
        rpc.assert_any_call("finish_whatsapp_wo", {"_notice_id": "test", "_status": expected})
        rpc.assert_any_call("claim_whatsapp_match_reschedule", {})
        rpc.assert_any_call("claim_whatsapp_match_reminder", {})
