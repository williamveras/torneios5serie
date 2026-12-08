#!/usr/bin/env python3
"""Send notices from the reschedule queue through the existing Resend connection."""
import hashlib
import json
import os
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from communication_mail import BASES, CATALOG, preference_url, render
from whatsapp_match_reminders import service_rpc


def email_time(value, language):
    if not value:
        return CATALOG[language]["reschedule_tbd"]
    date, hour = value.split(" às ", 1)
    if language == "en":
        day, month, year = date.split("/")
        date = f"{month}/{day}/{year}"
    return f"{date} {hour}"


def deliver(row):
    secret_name = row["secret_name"] or "RESEND_API_KEY"
    if not secret_name.startswith("RESEND_"):
        return "failed"
    ctx = row["context"]
    language = ctx["language"] if ctx["language"] in CATALOG else "pt"
    base = row["site"] if row["site"] in BASES else BASES[0]
    subject, plain, body = render(
        "reschedule", language, brand=row["brand"], tournament=row["tournament"],
        name=row["recipient"], opponent=row["opponent"],
        previous_when=email_time(row["previous_date_time"], language), when=email_time(row["date_time"], language),
        url=f"{base}/p/{row['tournament_id']}", preferences=preference_url(base, ctx),
    )
    brand = " ".join(row["brand"].replace("<", "").replace(">", "").split())
    sender = row["sender"] or "comunicacoes@5serie.net"
    payload = {"from": f"{brand} <{sender}>", "to": [row["address"]],
               "subject": " ".join(subject.split()), "text": plain, "html": body}
    address_hash = hashlib.sha256(row["address"].encode()).hexdigest()
    headers = {
        "Authorization": "Bearer " + os.environ[secret_name],
        "Content-Type": "application/json", "User-Agent": "Torneios-Realocacoes/1.0",
        "Idempotency-Key": f"match-reschedule/{row['event_id']}/{address_hash}",
    }
    with urlopen(Request("https://api.resend.com/emails", data=json.dumps(payload).encode(), headers=headers), timeout=15) as response:
        return "accepted" if json.load(response).get("id") else "uncertain"


def run():
    for _ in range(25):
        row = service_rpc("claim_email_match_reschedule", {})
        if not row:
            return
        status = "uncertain"
        try:
            status = deliver(row)
        except HTTPError as error:
            if error.code == 429:
                status = "retry"
            elif 400 <= error.code < 500:
                status = "failed"
        except KeyError:
            status = "failed"
        except (URLError, TimeoutError, ValueError):
            pass
        service_rpc("finish_email_match_reschedule", {
            "_event_id": row["event_id"], "_address": row["address"], "_status": status,
        })
        print(f"Email reschedule event={row['event_id']} status={status}")
        if status == "retry":
            break
        time.sleep(0.6)


if __name__ == "__main__":
    try:
        run()
    except (HTTPError, URLError, TimeoutError, ValueError, KeyError) as error:
        print(f"Email reschedule worker: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
