#!/usr/bin/env python3
"""Send tournament reminders through Resend SMTP from the VPS.

Run with --dry-run to verify the selection without sending or writing data.
"""

import argparse
import json
import smtplib
import sys
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen


from communication_mail import BASES, render, preference_url

API = "http://127.0.0.1:18000/rest/v1"
DEFAULT_BASE = "https://torneios.5serie.net"
DEFAULT_ADDRESS = "comunicacoes@5serie.net"


def read_env():
    return dict(
        line.split("=", 1)
        for line in Path("/opt/torneios-supabase/.env").read_text().splitlines()
        if "=" in line and not line.startswith("#")
    )


def request(env, path, params=None, payload=None):
    url = API + path + ("?" + urlencode(params, safe="(),.*") if params else "")
    body = json.dumps(payload).encode() if payload is not None else None
    headers = {
        "apikey": env["SERVICE_ROLE_KEY"],
        "Authorization": "Bearer " + env["SERVICE_ROLE_KEY"],
        "Accept": "application/json",
    }
    if body is not None:
        headers["Content-Type"] = "application/json"
    with urlopen(Request(url, data=body, headers=headers, method="POST" if body is not None else "GET"), timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def first(env, table, select, **filters):
    rows = request(env, "/" + table, {"select": select, "limit": 1, **{k: "eq." + str(v) for k, v in filters.items()}})
    return rows[0] if rows else None


def recipients(env, player_id):
    player = first(env, "players", "id,nome_completo,email,is_team,communication_language", id=player_id)
    if not player:
        return []
    if not player["is_team"]:
        return [(player["id"], player["nome_completo"], player["email"],player["communication_language"])] if player["email"] else []
    members = request(env, "/team_members", {"select": "id,member_nome,member_email,communication_language", "team_id": "eq." + player_id})
    return [(m["id"], m["member_nome"], m["member_email"],m["communication_language"]) for m in members if m["member_email"]]


def send(key, address, brand, recipient, subject, body, plain):
    message = EmailMessage()
    message["From"] = f"{brand} <{address}>"
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(plain)
    message.add_alternative(body, subtype="html")
    smtp = smtplib.SMTP("smtp.resend.com", 587, timeout=30)
    try:
        smtp.starttls()
        smtp.login("resend", key)
        smtp.send_message(message)
    finally:
        smtp.close()


def preview(env, minutes_before, window_minutes):
    matches = request(env, "/rpc/get_upcoming_matches_for_reminder", payload={
        "_minutes_before": minutes_before, "_window_minutes": window_minutes,
    })
    pending = 0
    for match in matches:
        sched = first(env, "match_schedule", "player1_id,player2_id,matchup_id,rodada,tournament_id", id=match["id"])
        if not sched:
            continue
        p1, p2 = sched["player1_id"], sched["player2_id"]
        filters = {"select": "published", "tournament_id": "eq." + sched["tournament_id"],
                   "or": f"(and(player1_id.eq.{p1},player2_id.eq.{p2}),and(player1_id.eq.{p2},player2_id.eq.{p1}))"}
        if sched["rodada"] is not None:
            filters["rodada"] = "eq." + str(sched["rodada"])
        if not any(row["published"] for row in request(env, "/matchups", filters)):
            continue
        for side in (p1, p2):
            for player_id, *_ in recipients(env, side):
                if not first(env, "match_reminders_sent", "id", schedule_id=match["id"], player_id=player_id):
                    pending += 1
    print(f"dry_run=True matches={len(matches)} pending={pending} sent=0")
    return 0


def deliver(env, row):
    ctx = row["context"]
    base = row["site"] if row["site"] in BASES else DEFAULT_BASE
    date, hour = row["date_time"].split(" às ")
    if ctx["language"] == "en":
        day, month, year = date.split("/")
        date = f"{month}/{day}/{year}"
    subject, plain, body = render(
        "reminder", ctx["language"], name=row["recipient"], opponent=row["opponent"],
        tournament=row["tournament"], when=f"{date} {hour}", brand=row["brand"],
        url=f"{base}/p/{row['tournament_id']}", preferences=preference_url(base, ctx),
    )
    secret = row["secret_name"] or "RESEND_API_KEY"
    if not secret.startswith("RESEND_"):
        raise ValueError("Invalid sender configuration")
    send(env[secret], row["sender"] or DEFAULT_ADDRESS, row["brand"], row["address"], subject, body, plain)


def run(dry_run, minutes_before=180, window_minutes=10):
    env = read_env()
    if dry_run:
        return preview(env, minutes_before, window_minutes)
    while True:
        row = request(env, "/rpc/claim_email_match_reminder", payload={})
        if not row:
            return 0
        status = "accepted"
        try:
            deliver(env, row)
        except (smtplib.SMTPRecipientsRefused, smtplib.SMTPResponseException, KeyError, ValueError, ConnectionRefusedError):
            status = "failed"
        except (OSError, smtplib.SMTPException):
            # A dropped connection after DATA may mean the server already accepted the mail.
            status = "uncertain"
        print(f"schedule={row['schedule_id']} recipient={row['recipient_id']} status={status}")
        request(env, "/rpc/finish_email_match_reminder", payload={
            "_schedule_id": row["schedule_id"], "_recipient_id": row["recipient_id"],
            "_match_at": row["match_at"], "_status": status,
        })


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--minutes-before", type=int, default=180)
    parser.add_argument("--window-minutes", type=int, default=10)
    args = parser.parse_args()
    if not args.dry_run and (args.minutes_before != 180 or args.window_minutes != 10):
        parser.error("time overrides require --dry-run")
    sys.exit(run(args.dry_run, args.minutes_before, args.window_minutes))
