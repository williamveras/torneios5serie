"""Exercise the delivery loop without making network calls."""
from unittest.mock import patch
import whatsapp_match_reminders as app

for language, command in [("pt", "SAIR"), ("en", "STOP"), ("es", "BAJA"), ("it", "STOP"), ("fr", "STOP")]:
    for event in [None, "reschedule"]:
        text = app.message_text(dict(language=language, brand="Org", tournament="Cup", nick="Nick1",
                                     opponent="Nick2", date_time="15/12/2026 às 19:00", event_id=event))
        assert all(word in text for word in ("Nick1", "Nick2", command, "19:00", "Cup"))
        assert "http" not in text

incoming = {"type": "chat", "body": " sair! ", "from": "351900000000@c.us", "id": {"fromMe": False}}
inbox = [incoming, incoming, {"type": "chat", "from": "123456789@lid", "content": "STOP"},
         {**incoming, "from": "351900000002@g.us"},
         {**incoming, "from": "351900000003@c.us", "id": {"fromMe": True}},
         {**incoming, "from": "351900000004@c.us", "body": "quero sair do grupo"},
         {**incoming, "from": "351900000005@c.us", "isForwarded": True}]
with patch.object(app, "wpp", side_effect=[{"status": "success", "response": inbox},
                                          {"phoneNumber": {"_serialized": "351900000001@c.us"}}]):
    assert app.cancellation_numbers() == ["351900000000", "351900000001"]

with patch.object(app, "connected", return_value=False), patch.object(app, "service_rpc") as rpc:
    app.send_pending()
    rpc.assert_called_once_with("whatsapp_sync_session", {"_online": False, "_stop": []})

notice = dict(notice_id="test", brand="Fixture", tournament="Cup", phone="mock", pix="fake-key")
for language in ("pt", "en", "es", "it", "fr"):
    for team in (True, False):
        text = app.message_text(dict(notice, language=language, is_team=team))
        for expected in ("W.O.", "R$ 10,00", "Leandro Batista", "fake-key", app.WHATSAPP_COPY[language]["footer"]):
            assert text.count(expected) == 1
        assert "R$ 12,50" in app.message_text(dict(notice, language=language, is_team=team, cents=1250))
        generic = app.message_text(dict(notice, language=language, is_team=team, pix=None))
        assert app.WO_CONTACT[language] in generic and "R$ 10,00" in generic
        assert not any(word in generic for word in ("Pix", "Leandro", "fake-key", "None"))

for response, expected in [({"status": "success", "response": True}, "accepted"), ({}, "failed"), (TimeoutError(), "uncertain")]:
    with patch.object(app, "connected", return_value=True), patch.object(app, "cancellation_numbers", return_value=[]), patch.object(app.time, "sleep"), \
            patch.object(app, "service_rpc", side_effect=[None, notice, None, None, None, None]) as rpc, \
            patch.object(app, "wpp", side_effect=[response]) as send:
        app.send_pending()
        send.assert_called_once()
        assert send.call_args.args[1]["phone"] == "mock"
        rpc.assert_any_call("finish_whatsapp_wo", {"_notice_id": "test", "_status": expected})
        rpc.assert_any_call("claim_whatsapp_match_reschedule", {})
        rpc.assert_any_call("claim_whatsapp_match_reminder", {})
