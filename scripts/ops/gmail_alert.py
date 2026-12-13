#!/usr/bin/env python3
"""Shared Gmail-based alert sender for VPS ops scripts (replaces Resend).

Sends a plain-text email from the connor@grayyachts.com Gmail account (OAuth
refresh token) to connor@grayyachts.com ONLY -- there is no parameter, env
var, or config field anywhere in this module that can change the recipient.
Internal alerts only; never used to email a lead or any other address.

Reads the same Gmail OAuth connection file the server email poller and CRM
reminder worker already use: {client_id, client_secret, refresh_token,
sender, enabled} at GMAIL_ALERT_CONFIG (default
/root/.config/graycapital/n8n/gmail-connor-grayyachts.json). Its contents are
never copied, printed, or logged. Checks mirror
/opt/grayyachts-automation/marketplace/reminder-worker.mjs: the connection
must be enabled, its stored sender must be connor@grayyachts.com, and the
token's own Gmail profile must report that same address before anything is
sent.

CLI:
    echo "body text" | python3 gmail_alert.py --from-name "Gray Yachts Health" --subject "..."
    python3 gmail_alert.py --from-name "..." --subject "..." --dry-run < body.txt

Prints {"id": "<gmail message id>"} on success. On failure, exits 1 with a
short, non-secret reason on stderr (HTTP status codes only -- never config
contents). --dry-run validates config presence/shape and sends nothing.

Library:
    from gmail_alert import send_alert, AlertError
    message_id = send_alert(subject, body, from_name)
"""
import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from email.header import Header
from pathlib import Path

RECIPIENT = 'connor@grayyachts.com'  # hard-coded; no override exists anywhere in this module
DEFAULT_CONFIG = Path('/root/.config/graycapital/n8n/gmail-connor-grayyachts.json')
TOKEN_URL = 'https://oauth2.googleapis.com/token'
PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile'
SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
TIMEOUT = 25


class AlertError(RuntimeError):
    """Raised with a short, non-secret message only (never config contents)."""


def _config_path():
    return Path(os.environ.get('GMAIL_ALERT_CONFIG', str(DEFAULT_CONFIG)))


def _load_config():
    path = _config_path()
    try:
        config = json.loads(path.read_text())
    except OSError as error:
        raise AlertError(f'cannot read Gmail alert config ({type(error).__name__})') from None
    except json.JSONDecodeError:
        raise AlertError('Gmail alert config is not valid JSON') from None
    # Same checks as reminder-worker.mjs's connectGmail: enabled, and the stored
    # sender must be exactly the one recipient this module will ever send to.
    sender = str(config.get('sender', '')).strip().lower()
    if not config.get('enabled'):
        raise AlertError('Gmail alert connection is not enabled')
    if sender != RECIPIENT:
        raise AlertError('Gmail alert connection sender does not match ' + RECIPIENT)
    for key in ('client_id', 'client_secret', 'refresh_token'):
        if not str(config.get(key, '')).strip():
            raise AlertError(f'Gmail alert config is missing {key}')
    return config


def _post_json(url, data, headers=None):
    request = urllib.request.Request(url, data=json.dumps(data).encode(),
                                      headers={'Content-Type': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail API HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail API unreachable') from None


def _refresh_token(config):
    request = urllib.request.Request(TOKEN_URL, data=urllib.parse.urlencode({
        'client_id': config['client_id'], 'client_secret': config['client_secret'],
        'refresh_token': config['refresh_token'], 'grant_type': 'refresh_token',
    }).encode(), headers={'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            token = json.loads(response.read().decode()).get('access_token')
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail token refresh HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail token refresh unreachable') from None
    if not token:
        raise AlertError('Gmail token refresh returned no access token')
    return token


def _verify_profile(access_token, sender):
    request = urllib.request.Request(PROFILE_URL, headers={'Authorization': 'Bearer ' + access_token})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            profile = json.loads(response.read().decode())
    except urllib.error.HTTPError as error:
        raise AlertError(f'Gmail profile check HTTP {error.code}') from None
    except urllib.error.URLError:
        raise AlertError('Gmail profile check unreachable') from None
    if str(profile.get('emailAddress', '')).strip().lower() != sender:
        raise AlertError('Gmail profile does not match the configured sender')


_HEADER_UNSAFE = re.compile(r'[\r\n]')


def _header_safe(value):
    # Strip CR/LF so a subject/from-name can never inject extra headers or recipients.
    return _HEADER_UNSAFE.sub(' ', str(value))


def _encode_header(value):
    value = _header_safe(value)
    try:
        value.encode('ascii')
        return value
    except UnicodeEncodeError:
        return Header(value, 'utf-8').encode()  # RFC 2047 encoded-word


def _format_from(sender, from_name):
    # The display name is RFC 2047-encoded if needed; the address itself stays
    # plain ASCII outside the encoded word, as RFC 2047 requires.
    name = _encode_header(from_name) if from_name else None
    return f'{name} <{sender}>' if name else sender


def _build_raw_message(sender, subject, body, from_name):
    headers = (
        f'From: {_format_from(sender, from_name)}\r\n'
        f'To: {RECIPIENT}\r\n'
        f'Subject: {_encode_header(subject)}\r\n'
        'MIME-Version: 1.0\r\n'
        'Content-Type: text/plain; charset="utf-8"\r\n'
        'Content-Transfer-Encoding: base64\r\n'
    )
    encoded_body = base64.b64encode(body.encode('utf-8')).decode('ascii')
    message = (headers + '\r\n' + encoded_body).encode('utf-8')
    return base64.urlsafe_b64encode(message).decode('ascii').rstrip('=')


def send_alert(subject, body, from_name):
    """Send subject/body to connor@grayyachts.com and return the Gmail message id.
    Raises AlertError (short, non-secret message) on any failure."""
    config = _load_config()
    sender = str(config['sender']).strip().lower()
    access_token = _refresh_token(config)
    _verify_profile(access_token, sender)
    raw = _build_raw_message(sender, subject, body, from_name)
    result = _post_json(SEND_URL, {'raw': raw}, headers={'Authorization': 'Bearer ' + access_token})
    message_id = result.get('id')
    if not message_id:
        raise AlertError('Gmail send did not return a message id')
    return message_id


def main():
    parser = argparse.ArgumentParser(description='Send a VPS alert email via Gmail to connor@grayyachts.com.')
    parser.add_argument('--from-name', required=True)
    parser.add_argument('--subject', required=True)
    parser.add_argument('--dry-run', action='store_true', help='Validate config and print what would be sent; send nothing.')
    args = parser.parse_args()
    body = sys.stdin.read()
    if args.dry_run:
        try:
            _load_config()  # validates presence/shape without printing it
        except AlertError as error:
            print(str(error), file=sys.stderr)
            sys.exit(1)
        print(json.dumps({'dry_run': True, 'to': RECIPIENT, 'subject': args.subject, 'from_name': args.from_name}))
        return
    try:
        message_id = send_alert(args.subject, body, args.from_name)
    except AlertError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    print(json.dumps({'id': message_id}))


if __name__ == '__main__':
    main()
