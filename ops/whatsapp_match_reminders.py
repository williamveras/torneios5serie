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
CENTRAL_SITE = "https://torneios.5serie.net"
SUPABASE_RPC = "http://127.0.0.1:18000/rest/v1/rpc/"
WPP_API = "http://127.0.0.1:21465/api/torneios-central/"
QR_PATTERN = re.compile(r"data:image/png;base64,[A-Za-z0-9+/=]+")
WHATSAPP_COPY = {
    "pt": {
        "reminder": "Lembrete de partida", "reschedule": "Partida realocada", "opponent": "Adversário",
        "time": "Horário", "previous": "Horário anterior", "new": "Novo horário", "tbd": "a definir",
        "zone": "Brasília", "at": " às ", "link": "Confira o confronto",
        "footer": "Este número é usado apenas para enviar lembretes. As mensagens enviadas para este número não são visualizadas.",
    },
    "en": {
        "reminder": "Match reminder", "reschedule": "Match rescheduled", "opponent": "Opponent",
        "time": "Date and time", "previous": "Previous date and time", "new": "New date and time", "tbd": "to be confirmed",
        "zone": "Brasília time", "at": " at ", "link": "View match",
        "footer": "This number is only used to send reminders. Messages sent to this number are not monitored.",
    },
    "es": {
        "reminder": "Recordatorio de partida", "reschedule": "Partida reprogramada", "opponent": "Rival",
        "time": "Fecha y hora", "previous": "Fecha y hora anteriores", "new": "Nueva fecha y hora", "tbd": "por confirmar",
        "zone": "hora de Brasilia", "at": " a las ", "link": "Ver partida",
        "footer": "Este número solo se usa para enviar recordatorios. No se leen los mensajes enviados a este número.",
    },
    "fr": {
        "reminder": "Rappel de match", "reschedule": "Match reprogrammé", "opponent": "Adversaire",
        "time": "Date et heure", "previous": "Date et heure précédentes", "new": "Nouvelle date et heure", "tbd": "à confirmer",
        "zone": "heure de Brasília", "at": " à ", "link": "Voir le match",
        "footer": "Ce numéro sert uniquement à envoyer des rappels. Les messages envoyés à ce numéro ne sont pas lus.",
    },
    "it": {
        "reminder": "Promemoria della partita", "reschedule": "Partita riprogrammata", "opponent": "Avversario",
        "time": "Data e ora", "previous": "Data e ora precedenti", "new": "Nuova data e ora", "tbd": "da confermare",
        "zone": "ora di Brasilia", "at": " alle ", "link": "Vedi la partita",
        "footer": "Questo numero è usato solo per inviare promemoria. I messaggi inviati a questo numero non vengono letti.",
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


def message_text(row):
    def clean(value):
        return " ".join(value.replace("*", "").split())
    language = row.get("language")
    if language not in WHATSAPP_COPY:
        language = "pt"
    copy = WHATSAPP_COPY[language]

    def format_time(value):
        if not value:
            return copy["tbd"]
        date, time_of_day = value.split(" às ", 1)
        if language == "en":
            day, month, year = date.split("/")
            date = f"{month}/{day}/{year}"
        return f"{date}{copy['at']}{time_of_day} ({copy['zone']})"

    site = row["site"] if row["site"] in ORIGINS else CENTRAL_SITE
    link = f"{site}/p/{row['tournament_id']}"
    if language != "pt":
        link += f"?lang={language}"
    title = copy["reminder"]
    time_lines = f"{copy['time']}: {format_time(row['date_time'])}"
    if row.get("event_id"):
        title = copy["reschedule"]
        previous = row.get("previous_date_time")
        time_lines = f"{copy['new']}: {format_time(row['date_time'])}"
        if previous:
            time_lines = f"{copy['previous']}: {format_time(previous)}\n{time_lines}"
    return (f"*{clean(row['brand'])}*\n\n"
            f"{title} — {clean(row['tournament'])}\n"
            f"{copy['opponent']}: {clean(row['opponent'])}\n"
            f"{time_lines}\n\n"
            f"{copy['link']}: {link}\n\n"
            f"{copy['footer']}")


def send_pending(status_only=False):
    if not connected():
        print("WhatsApp central: desconectado")
        return
    if status_only:
        print("WhatsApp central: conectado")
        return
    reschedules_left = 10
    for _ in range(25):
        row = service_rpc("claim_whatsapp_match_reschedule", {}) if reschedules_left else None
        if row:
            reschedules_left -= 1
        else:
            reschedules_left = 0
            row = service_rpc("claim_whatsapp_match_reminder", {})
        if not row:
            break
        result = "uncertain"
        try:
            reply = wpp("send-message", {"phone": row["phone"], "isGroup": False, "message": message_text(row)})
            result = "accepted" if isinstance(reply, dict) and reply.get("status") == "success" and reply.get("response") else "failed"
        except HTTPError as error:
            result = "failed" if 400 <= error.code < 500 else "uncertain"
            print(f"WhatsApp schedule={row['schedule_id']} HTTP={error.code}", file=sys.stderr)
        except (URLError, TimeoutError, ValueError) as error:
            print(f"WhatsApp schedule={row['schedule_id']} error={type(error).__name__}", file=sys.stderr)
        if row.get("event_id"):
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
