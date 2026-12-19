#!/usr/bin/env python3
"""One fixed WPPConnect session for tournament reminders and its private pairing panel."""
import argparse
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ORIGINS = {
    "https://torneios.5serie.net",
    "https://torneios.vini10.com",
    "https://torneios.amizadevip.com.br",
}
SUPABASE_RPC = "http://127.0.0.1:18000/rest/v1/rpc/"
WPP_API = "http://127.0.0.1:21465/api/torneios-central/"
QR_PATTERN = re.compile(r"data:image/png;base64,[A-Za-z0-9+/=]+")
WHATSAPP_COPY = {
    "pt": {
        "reminder": "Lembrete de partida", "reschedule": "Partida realocada", "opponent": "Adversário",
        "time": "Horário", "previous": "Horário anterior", "new": "Novo horário", "tbd": "a definir",
        "zone": "Brasília", "at": " às ", "hello": "Olá",
        "footer": "Para cancelar todos os avisos de torneios por WhatsApp, responda SAIR. Outras respostas não são acompanhadas.",
    },
    "en": {
        "reminder": "Match reminder", "reschedule": "Match rescheduled", "opponent": "Opponent",
        "time": "Date and time", "previous": "Previous date and time", "new": "New date and time", "tbd": "to be confirmed",
        "zone": "Brasília time", "at": " at ", "hello": "Hello",
        "footer": "Reply STOP to cancel all tournament notifications on WhatsApp. Other replies are not monitored.",
    },
    "es": {
        "reminder": "Recordatorio de partida", "reschedule": "Partida reprogramada", "opponent": "Rival",
        "time": "Fecha y hora", "previous": "Fecha y hora anteriores", "new": "Nueva fecha y hora", "tbd": "por confirmar",
        "zone": "hora de Brasilia", "at": " a las ", "hello": "Hola",
        "footer": "Responde BAJA para cancelar todos los avisos de torneos por WhatsApp. No se revisan otras respuestas.",
    },
    "fr": {
        "reminder": "Rappel de match", "reschedule": "Match reprogrammé", "opponent": "Adversaire",
        "time": "Date et heure", "previous": "Date et heure précédentes", "new": "Nouvelle date et heure", "tbd": "à confirmer",
        "zone": "heure de Brasília", "at": " à ", "hello": "Bonjour",
        "footer": "Répondez STOP pour désactiver toutes les notifications de tournois sur WhatsApp. Les autres réponses ne sont pas suivies.",
    },
    "it": {
        "reminder": "Promemoria della partita", "reschedule": "Partita riprogrammata", "opponent": "Avversario",
        "time": "Data e ora", "previous": "Data e ora precedenti", "new": "Nuova data e ora", "tbd": "da confermare",
        "zone": "ora di Brasilia", "at": " alle ", "hello": "Ciao",
        "footer": "Rispondi STOP per disattivare tutti gli avvisi dei tornei su WhatsApp. Le altre risposte non vengono lette.",
    },
}


def json_request(url, bearer, payload=None, apikey=None, timeout=12):
    body = json.dumps(payload).encode() if payload is not None else None
    headers = {"Authorization": "Bearer " + bearer, "Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if apikey:
        headers["apikey"] = apikey
    with urlopen(Request(url, data=body, headers=headers), timeout=timeout) as response:
        raw = response.read(2_000_000)
        return json.loads(raw) if raw else None


def wpp(endpoint, payload=None):
    return json_request(WPP_API + endpoint, os.environ["WPP_SESSION_TOKEN"], payload)


def connected():
    try:
        state = wpp("check-connection-session")
    except HTTPError as error:
        if error.code == 404:
            return False
        raise
    return isinstance(state, dict) and state.get("status") is True


def can_manage_whatsapp(authorization):
    if not authorization.startswith("Bearer ") or len(authorization) > 8192:
        return False
    try:
        account = json_request(SUPABASE_RPC + "account_access_status", authorization[7:], {}, os.environ["SUPABASE_ANON_KEY"])
    except HTTPError as error:
        if error.code in (400, 401, 403):
            return False
        raise
    return isinstance(account, dict) and account.get("status") == "approved" and account.get("can_manage_whatsapp") is True


def pairing_state():
    if connected():
        return {"connected": True}
    try:
        state = wpp("status-session")
    except HTTPError as error:
        if error.code == 404:
            return {"connected": False}
        raise
    qr = state.get("qrcode") if isinstance(state, dict) else None
    return {"connected": False, "qr": qr if isinstance(qr, str) and QR_PATTERN.fullmatch(qr) else None}


class PairingHandler(BaseHTTPRequestHandler):
    # The QR and credentials must never appear in request or service logs.
    lock = threading.Lock()
    last_start = float("-inf")

    def log_message(self, *_):
        pass

    def respond(self, status, result=None):
        body = json.dumps(result).encode() if result is not None else b""
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization")
        self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        self.respond(204 if self.headers.get("Origin") in ORIGINS else 403)

    def do_GET(self):
        self.handle_pairing(False)

    def do_POST(self):
        self.handle_pairing(True)

    def handle_pairing(self, start):
        if self.path != ("/pair" if start else "/status"):
            self.respond(404)
            return
        if self.headers.get("Origin") not in ORIGINS | {None}:
            self.respond(403)
            return
        try:
            if not can_manage_whatsapp(self.headers.get("Authorization", "")):
                self.respond(403, {"error": "Sua conta não tem permissão para conectar o WhatsApp dos lembretes."})
                return
            if start:
                with self.lock:
                    if not connected() and time.monotonic() - PairingHandler.last_start >= 8:
                        wpp("start-session", {"waitQrCode": False})
                        PairingHandler.last_start = time.monotonic()
            self.respond(200, pairing_state())
        except (HTTPError, URLError, TimeoutError, ValueError, KeyError) as error:
            print(f"WhatsApp pairing: {type(error).__name__}", file=sys.stderr)
            self.respond(502, {"error": "Não foi possível consultar a sessão do WhatsApp. Tente novamente."})


def service_rpc(name, payload):
    key = os.environ["SUPABASE_SERVICE_KEY"]
    return json_request(SUPABASE_RPC + name, key, payload, key)


WO_COPY = {
    "pt": (
        "Foi registrada uma penalidade de W.O. por não comparecimento.",
        "Sua dupla recebeu uma penalidade de W.O. por não comparecimento. Combine o pagamento com sua dupla e o moderador para evitar duplicidade.",
        "Para continuar no torneio e participar dos demais jogos da rodada, pague a multa de {fee} até o fim desta rodada.",
        "Chave Pix", "Envie o comprovante ao moderador Leandro Batista.",
    ),
    "en": (
        "A walkover (W.O.) penalty was recorded for your absence.",
        "Your team received a walkover (W.O.) penalty for a no-show. Coordinate payment with your partner and the moderator to avoid duplicate payments.",
        "To stay in the tournament and play the remaining matches of this round, pay the {fee} fine by the end of this round.",
        "Pix key", "Send proof of payment to moderator Leandro Batista.",
    ),
    "es": (
        "Se registró una penalización por incomparecencia (W.O.).",
        "Tu equipo recibió una penalización por incomparecencia (W.O.). Coordina el pago con tu compañero y el moderador para evitar pagos duplicados.",
        "Para seguir en el torneo y jugar los demás partidos de la ronda, paga la multa de {fee} antes de que termine esta ronda.",
        "Clave Pix", "Envía el comprobante al moderador Leandro Batista.",
    ),
    "fr": (
        "Une pénalité pour absence (W.O.) a été enregistrée.",
        "Votre équipe a reçu une pénalité pour absence (W.O.). Coordonnez le paiement avec votre partenaire et le modérateur pour éviter un double paiement.",
        "Pour rester dans le tournoi et jouer les autres matchs de ce tour, réglez l’amende de {fee} avant la fin de ce tour.",
        "Clé Pix", "Envoyez le justificatif de paiement au modérateur Leandro Batista.",
    ),
    "it": (
        "È stata registrata una penalità per mancata presentazione (W.O.).",
        "La tua squadra ha ricevuto una penalità per mancata presentazione (W.O.). Concorda il pagamento con il tuo compagno e il moderatore per evitare doppi pagamenti.",
        "Per restare nel torneo e giocare le altre partite del turno, paga la multa di {fee} entro la fine di questo turno.",
        "Chiave Pix", "Invia la ricevuta al moderatore Leandro Batista.",
    ),
}


WO_CONTACT = {
    "pt": "Entre em contato com um dos moderadores pelo grupo do torneio para obter os dados de pagamento.",
    "en": "Contact a moderator in the tournament group for payment details.",
    "es": "Contacta con uno de los moderadores en el grupo del torneo para obtener los datos de pago.",
    "fr": "Contactez un modérateur dans le groupe du tournoi pour obtenir les informations de paiement.",
    "it": "Contatta uno dei moderatori nel gruppo del torneo per ottenere i dati per il pagamento.",
}


def message_text(row):
    def clean(value):
        return " ".join(value.replace("*", "").split())
    language = row.get("language")
    if language not in WHATSAPP_COPY:
        language = "pt"
    copy = WHATSAPP_COPY[language]
    if row.get("notice_id"):
        single, team, instructions, label, receipt = WO_COPY[language]
        cents = int(row.get("cents", 1000))
        instructions = instructions.format(fee=f"R$ {cents // 100},{cents % 100:02d}")
        payment = f"{label}:\n{row['pix']}\n\n{receipt}" if row.get("pix") else WO_CONTACT[language]
        return (f"*{clean(row['brand'])}*\n{clean(row['tournament'])}\n\n"
                f"{team if row.get('is_team') else single}\n\n{instructions}\n\n"
                f"{payment}\n\n{copy['footer']}")

    def format_time(value):
        if not value:
            return copy["tbd"]
        date, time_of_day = value.split(" às ", 1)
        if language == "en":
            day, month, year = date.split("/")
            date = f"{month}/{day}/{year}"
        return f"{date}{copy['at']}{time_of_day} ({copy['zone']})"

    nick = clean(row.get("nick") or "")
    greeting = copy["hello"] + (", " + nick if nick else "") + "!"
    opponent = clean(row.get("opponent") or "") or copy["tbd"]
    title = copy["reminder"]
    time_lines = f"{copy['time']}: {format_time(row['date_time'])}"
    if row.get("event_id"):
        title = copy["reschedule"]
        previous = row.get("previous_date_time")
        time_lines = f"{copy['new']}: {format_time(row['date_time'])}"
        if previous:
            time_lines = f"{copy['previous']}: {format_time(previous)}\n{time_lines}"
    return (f"*{clean(row['brand'])}*\n\n"
            f"{greeting}\n{title} — {clean(row['tournament'])}\n"
            f"{copy['opponent']}: {opponent}\n"
            f"{time_lines}\n\n"
            f"{copy['footer']}")


def serialized(value):
    return value.get("_serialized") if isinstance(value, dict) else value


def cancellation_numbers():
    # Only examine incoming private text commands. Never log conversations.
    inbox = wpp("all-unread-messages")
    if not isinstance(inbox, dict) or inbox.get("status") != "success" or not isinstance(inbox.get("response"), list):
        raise ValueError("Unread messages unavailable")
    phones = set()
    for msg in inbox["response"]:
        if not isinstance(msg, dict) or msg.get("type") != "chat":
            continue
        key = msg.get("id")
        if msg.get("fromMe") or (isinstance(key, dict) and key.get("fromMe")):
            continue
        if msg.get("isGroupMsg") or msg.get("broadcast") or msg.get("isForwarded"):
            continue
        body = msg.get("content") or msg.get("body")
        if not isinstance(body, str) or body.strip().upper().rstrip(".!") not in {"SAIR", "STOP", "BAJA", "PARAR", "CANCELAR"}:
            continue
        sender = serialized(msg.get("from")) or ""
        if re.fullmatch(r"[0-9]{6,20}@lid", sender):
            entry = wpp("contact/pn-lid/" + sender)
            sender = serialized(entry.get("phoneNumber")) if isinstance(entry, dict) else None
            if not sender:
                raise ValueError("Unresolved WhatsApp cancellation")
        if re.fullmatch(r"[1-9][0-9]{7,14}@(c\.us|s\.whatsapp\.net)", sender):
            phones.add(sender.split("@")[0])
    return sorted(phones)


def sync_session(online, stops=None):
    service_rpc("whatsapp_sync_session", {"_online": online, "_stop": stops or []})


def send_pending(status_only=False):
    if status_only:
        print("WhatsApp central: " + ("conectado" if connected() else "desconectado"))
        return
    try:
        if not connected():
            sync_session(False)
            print("WhatsApp central: desconectado")
            return
        sync_session(True, cancellation_numbers())
    except (HTTPError, URLError, TimeoutError, ValueError, KeyError):
        sync_session(False)
        raise
    wo_left = 5
    reschedules_left = 10
    for _ in range(25):
        row = service_rpc("claim_whatsapp_wo", {}) if wo_left else None
        if row:
            wo_left -= 1
        else:
            wo_left = 0
            row = service_rpc("claim_whatsapp_match_reschedule", {}) if reschedules_left else None
            reschedules_left = reschedules_left - 1 if row else 0
        if not row:
            row = service_rpc("claim_whatsapp_match_reminder", {})
        if not row:
            break
        result = "uncertain"
        reference = row.get("notice_id") or row["schedule_id"]
        try:
            reply = wpp("send-message", {"phone": row["phone"], "isGroup": False, "message": message_text(row)})
            result = "accepted" if isinstance(reply, dict) and reply.get("status") == "success" and reply.get("response") else "failed"
        except HTTPError as error:
            result = "failed" if 400 <= error.code < 500 else "uncertain"
            print(f"WhatsApp id={reference} HTTP={error.code}", file=sys.stderr)
        except (URLError, TimeoutError, ValueError) as error:
            print(f"WhatsApp id={reference} error={type(error).__name__}", file=sys.stderr)
        if row.get("notice_id"):
            service_rpc("finish_whatsapp_wo", {"_notice_id": reference, "_status": result})
            print(f"WhatsApp WO notice={reference} status={result}")
        elif row.get("event_id"):
            service_rpc("finish_whatsapp_match_reschedule", {
                "_event_id": row["event_id"], "_phone": row["phone"], "_status": result,
            })
            print(f"WhatsApp reschedule schedule={row['schedule_id']} status={result}")
        else:
            service_rpc("finish_whatsapp_match_reminder", {
                "_schedule_id": row["schedule_id"], "_phone": row["phone"],
                "_match_at": row["match_at"], "_status": result,
            })
            print(f"WhatsApp reminder schedule={row['schedule_id']} status={result}")
        # Do not keep claiming messages if the session has dropped.
        if result != "accepted" and not connected():
            sync_session(False)
            break
        time.sleep(0.6)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("pairing", "send", "status"))
    mode = parser.parse_args().mode
    if mode == "pairing":
        ThreadingHTTPServer(("127.0.0.1", 18172), PairingHandler).serve_forever()
    else:
        try:
            send_pending(status_only=mode == "status")
        except (HTTPError, URLError, TimeoutError, ValueError, KeyError) as error:
            print(f"WhatsApp worker: {type(error).__name__}", file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
