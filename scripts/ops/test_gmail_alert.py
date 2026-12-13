"""Tests for gmail_alert.py (run: python3 -m unittest test_gmail_alert).

No network: urllib.request.urlopen is mocked throughout. The module is loaded
fresh per test via importlib so GMAIL_ALERT_CONFIG can be patched cleanly.
"""
import base64
import importlib.util
import json
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).with_name('gmail_alert.py')
spec = importlib.util.spec_from_file_location('gmail_alert', HERE)
ga = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ga)

GOOD_CONFIG = {
    'client_id': 'id-123', 'client_secret': 'shh', 'refresh_token': 'rt-456',
    'sender': 'connor@grayyachts.com', 'enabled': True,
}


def write_config(tmp_path, overrides=None):
    config = {**GOOD_CONFIG, **(overrides or {})}
    path = Path(tmp_path) / 'gmail.json'
    path.write_text(json.dumps(config))
    return path


def decode_raw_message(raw):
    padded = raw + '=' * (-len(raw) % 4)
    return base64.urlsafe_b64decode(padded).decode('utf-8')


class FakeResponse:
    def __init__(self, payload):
        self._payload = json.dumps(payload).encode()
    def read(self):
        return self._payload
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return None


class SendAlertTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config_path = write_config(self.tmp.name)
        self.stack = __import__('contextlib').ExitStack()
        self.stack.enter_context(patch.object(ga, '_config_path', return_value=self.config_path))
        self.requests = []

    def tearDown(self):
        self.stack.close()
        self.tmp.cleanup()

    def fake_urlopen(self, responses):
        def _urlopen(request, timeout=None):
            self.requests.append(request)
            return responses.pop(0)
        return _urlopen

    def test_happy_path_sends_to_fixed_recipient_and_returns_id(self):
        responses = [
            FakeResponse({'access_token': 'tok-abc'}),  # token refresh
            FakeResponse({'emailAddress': 'connor@grayyachts.com'}),  # profile check
            FakeResponse({'id': 'msg-789'}),  # send
        ]
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            message_id = ga.send_alert('Subject line', 'Body text', 'Gray Yachts Health')
        self.assertEqual(message_id, 'msg-789')
        send_request = self.requests[-1]
        self.assertEqual(send_request.full_url, ga.SEND_URL)
        raw = json.loads(send_request.data.decode())['raw']
        decoded = decode_raw_message(raw)
        self.assertIn('To: connor@grayyachts.com\r\n', decoded)
        self.assertIn('Subject: Subject line\r\n', decoded)
        self.assertIn('From: Gray Yachts Health <connor@grayyachts.com>\r\n', decoded)

    def test_recipient_is_always_the_fixed_address_regardless_of_sender_case(self):
        write_config(self.tmp.name, {'sender': 'Connor@GrayYachts.com'})
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            ga.send_alert('S', 'B', 'From Name')
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        self.assertIn('To: connor@grayyachts.com\r\n', decoded)

    def test_disabled_connection_refuses_to_send(self):
        write_config(self.tmp.name, {'enabled': False})
        with self.assertRaises(ga.AlertError) as cm:
            ga.send_alert('S', 'B', 'N')
        self.assertIn('not enabled', str(cm.exception))
        self.assertEqual(self.requests, [])

    def test_sender_other_than_connor_refuses_to_send(self):
        write_config(self.tmp.name, {'sender': 'someone-else@grayyachts.com'})
        with self.assertRaises(ga.AlertError) as cm:
            ga.send_alert('S', 'B', 'N')
        self.assertIn('does not match', str(cm.exception))
        self.assertEqual(self.requests, [])

    def test_profile_mismatch_after_refresh_refuses_to_send(self):
        responses = [FakeResponse({'access_token': 'tok'}), FakeResponse({'emailAddress': 'wrong@grayyachts.com'})]
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            with self.assertRaises(ga.AlertError) as cm:
                ga.send_alert('S', 'B', 'N')
        self.assertIn('does not match', str(cm.exception))
        # The send endpoint must never be called once the profile check fails.
        self.assertEqual(len(self.requests), 2)

    def test_missing_config_field_refuses_without_reading_network(self):
        write_config(self.tmp.name, {'refresh_token': ''})
        with self.assertRaises(ga.AlertError) as cm:
            ga.send_alert('S', 'B', 'N')
        self.assertIn('refresh_token', str(cm.exception))
        self.assertEqual(self.requests, [])

    def test_missing_config_file_error_names_no_path_or_secret(self):
        with patch.object(ga, '_config_path', return_value=Path(self.tmp.name) / 'nope.json'):
            with self.assertRaises(ga.AlertError) as cm:
                ga.send_alert('S', 'B', 'N')
        message = str(cm.exception)
        self.assertNotIn(self.tmp.name, message)
        self.assertNotIn('shh', message)
        self.assertNotIn('rt-456', message)

    def test_http_error_surfaces_only_the_status_code(self):
        def _urlopen(request, timeout=None):
            headers = Message()
            raise ga.urllib.error.HTTPError(request.full_url, 503, 'Service Unavailable', headers, None)
        with patch.object(ga.urllib.request, 'urlopen', _urlopen):
            with self.assertRaises(ga.AlertError) as cm:
                ga.send_alert('S', 'B', 'N')
        message = str(cm.exception)
        self.assertIn('503', message)
        self.assertNotIn('shh', message)
        self.assertNotIn('rt-456', message)

    def test_subject_header_injection_is_stripped(self):
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        malicious_subject = 'Hi\r\nBcc: attacker@evil.example\r\nSubject: Hijacked'
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            ga.send_alert(malicious_subject, 'B', 'N')
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        header_block = decoded.split('\r\n\r\n', 1)[0]
        header_lines = header_block.split('\r\n')
        # Exactly six header lines: no injected CRLF turned part of the subject into its own header.
        self.assertEqual(len(header_lines), 6, header_lines)
        self.assertFalse(any(l.startswith('Bcc:') for l in header_lines), header_lines)
        self.assertEqual(sum(l.startswith('Subject:') for l in header_lines), 1, header_lines)
        # The injected CRLF became literal text inside the one Subject value instead.
        subject_line = next(l for l in header_lines if l.startswith('Subject:'))
        self.assertIn('Bcc: attacker@evil.example', subject_line)

    def test_from_name_header_injection_is_stripped(self):
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        malicious_name = 'Name\r\nTo: attacker@evil.example'
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            ga.send_alert('S', 'B', malicious_name)
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        header_block = decoded.split('\r\n\r\n', 1)[0]
        header_lines = header_block.split('\r\n')
        # Exactly six header lines, exactly one of them the real To:, addressed to the fixed recipient only.
        self.assertEqual(len(header_lines), 6, header_lines)
        to_lines = [l for l in header_lines if l.startswith('To:')]
        self.assertEqual(to_lines, ['To: connor@grayyachts.com'])

    def test_non_ascii_subject_is_rfc2047_encoded(self):
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            ga.send_alert('Gray Yachts — alert', 'B', 'N')
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        subject_line = next(l for l in decoded.split('\r\n') if l.startswith('Subject:'))
        self.assertIn('=?utf-8?', subject_line.lower())

    def test_alert_to_env_var_is_ignored(self):
        # There is no ALERT_TO reading anywhere in this module; setting the env
        # var some other alert sender used to honor must not change the recipient.
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        with patch.dict(__import__('os').environ, {'ALERT_TO': 'someone-else@example.com', 'WATCHDOG_ALERT_TO': 'other@example.com'}):
            with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
                ga.send_alert('S', 'B', 'N')
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        self.assertIn('To: connor@grayyachts.com\r\n', decoded)
        self.assertNotIn('someone-else@example.com', decoded)
        self.assertNotIn('other@example.com', decoded)

    def test_recipient_constant_cannot_be_influenced_by_config(self):
        write_config(self.tmp.name, {'sender': 'connor@grayyachts.com', 'to': 'someone-else@example.com', 'recipient': 'nope@example.com'})
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'm1'})]
        with patch.object(ga.urllib.request, 'urlopen', self.fake_urlopen(responses)):
            ga.send_alert('S', 'B', 'N')
        decoded = decode_raw_message(json.loads(self.requests[-1].data.decode())['raw'])
        self.assertIn('To: connor@grayyachts.com\r\n', decoded)


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config_path = write_config(self.tmp.name)
        self.stack = __import__('contextlib').ExitStack()
        self.stack.enter_context(patch.object(ga, '_config_path', return_value=self.config_path))

    def tearDown(self):
        self.stack.close()
        self.tmp.cleanup()

    def run_cli(self, args, stdin_text='body'):
        import io
        import sys
        argv = ['gmail_alert.py'] + args
        stdout, stderr = io.StringIO(), io.StringIO()
        exit_code = 0
        with patch.object(sys, 'argv', argv), patch.object(sys, 'stdin', io.StringIO(stdin_text)), \
             patch.object(sys, 'stdout', stdout), patch.object(sys, 'stderr', stderr):
            try:
                ga.main()
            except SystemExit as exc:
                exit_code = exc.code or 0
        return exit_code, stdout.getvalue(), stderr.getvalue()

    def test_dry_run_prints_plan_and_sends_nothing(self):
        with patch.object(ga.urllib.request, 'urlopen', side_effect=AssertionError('must not send over the network')):
            code, out, err = self.run_cli(['--from-name', 'Watchdog', '--subject', 'Test subject', '--dry-run'])
        self.assertEqual(code, 0)
        payload = json.loads(out)
        self.assertTrue(payload['dry_run'])
        self.assertEqual(payload['to'], 'connor@grayyachts.com')
        self.assertNotIn('shh', out)
        self.assertNotIn('rt-456', out)

    def test_dry_run_still_validates_config_presence(self):
        write_config(self.tmp.name, {'enabled': False})
        code, out, err = self.run_cli(['--from-name', 'Watchdog', '--subject', 'Test', '--dry-run'])
        self.assertEqual(code, 1)
        self.assertIn('not enabled', err)
        self.assertNotIn('shh', err)

    def test_cli_success_prints_id_json(self):
        responses = [FakeResponse({'access_token': 't'}), FakeResponse({'emailAddress': 'connor@grayyachts.com'}), FakeResponse({'id': 'msg-1'})]
        calls = []
        def _urlopen(request, timeout=None):
            calls.append(request)
            return responses.pop(0)
        with patch.object(ga.urllib.request, 'urlopen', _urlopen):
            code, out, err = self.run_cli(['--from-name', 'Watchdog', '--subject', 'Test'], stdin_text='the body')
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), {'id': 'msg-1'})

    def test_cli_failure_exits_1_with_non_secret_stderr(self):
        def _urlopen(request, timeout=None):
            headers = Message()
            raise ga.urllib.error.HTTPError(request.full_url, 401, 'Unauthorized', headers, None)
        with patch.object(ga.urllib.request, 'urlopen', _urlopen):
            code, out, err = self.run_cli(['--from-name', 'Watchdog', '--subject', 'Test'])
        self.assertEqual(code, 1)
        self.assertIn('401', err)
        self.assertEqual(out, '')
        self.assertNotIn('shh', err)
        self.assertNotIn('rt-456', err)


if __name__ == '__main__':
    unittest.main()
