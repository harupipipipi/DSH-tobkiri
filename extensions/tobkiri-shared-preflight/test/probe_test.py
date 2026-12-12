"""Exercise the real Node Host through a fresh, non-user pseudo-terminal."""
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import subprocess
import tempfile
import termios
import time
import unittest

NODE = shutil.which("node")
HOST = Path(__file__).resolve().with_name("host.mjs")
QUESTION = re.compile(rb"ALLOW [a-f0-9]{12}")
ENDING = "空行や別の入力は拒否: ".encode()


class Admission(unittest.TestCase):
    def exercise(self, name, prompts, reads, requests, *statuses):
        with tempfile.TemporaryDirectory(prefix="dsh-share-") as home:
            master, slave = pty.openpty()
            self.addCleanup(os.close, master)
            self.addCleanup(os.close, slave)
            flags = termios.tcgetattr(slave)
            flags[3] &= ~termios.ECHO
            termios.tcsetattr(slave, termios.TCSANOW, flags)
            tty = name != "pipe"
            env = {"HOME": home, "DSH_HOME": home}
            proc = subprocess.Popen([NODE, HOST, name], cwd=home, env=env,
                                    stdin=slave if tty else subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=slave, start_new_session=True)
            try:
                deadline = time.monotonic() + 8
                pending, answers = b"", []
                while time.monotonic() < deadline:
                    if select.select([master], [], [], 0.025)[0]:
                        pending += os.read(master, 8192)
                        self.assertTrue(b"NOT_FOR_DISPLAY" not in pending and len(pending) < 8192)
                        if ENDING in pending:
                            for required in ["Profile: fixture", "session-A", "版: 3", "期限 (UTC)",
                                             "11111111-2222-4333-8444-555555555555", "tobkiri-shared-preflight-v1",
                                             "https://api.deepseek.com/anthropic/v1/messages", "Reply with exactly OK.",
                                             "deepseek-flash", "請求先・所有者は未確認"]:
                                self.assertTrue(required.encode() in pending)
                            match = QUESTION.findall(pending)
                            self.assertTrue(len(match) == 1 and match[0] not in answers)
                            answers.append(match[0])
                            line = answers[0] if name == "replay" else answers[-1]
                            if name != "withdrawn":
                                os.write(master, (b"" if name == "decline" else line) + b"\n")
                            pending = b""
                    elif proc.poll() is not None:
                        break
                self.assertTrue(proc.poll() == 0, "synthetic Host did not complete: " + name)
                self.assertEqual(len(answers), prompts)
                # No arbitrary CLI/provider text is copied to the test log.
                self.assertTrue(b"NOT_FOR_DISPLAY" not in pending)
                expected = {"reads": reads, "requests": requests, "statuses": list(statuses)}
                self.assertTrue(json.loads(proc.stdout.read()) == expected, "unexpected counters: " + name)
                self.assertFalse(os.listdir(home))
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
                proc.stdout.close()

    def test_preconditions_never_read_or_send(self):
        for case in ["revoked", "expired", "profile", "detached", "unsafe-label", "pipe", "forged",
                     "wrong-purpose", "wrong-endpoint", "source-removed"]:
            with self.subTest(case=case):
                self.exercise(case, 0, 0, 0, "blocked")

    def test_pending_withdrawal(self):
        self.exercise("withdrawn", 1, 0, 0, "blocked")

    def test_declined(self):
        self.exercise("decline", 1, 0, 0, "declined")

    def test_buffered(self):
        self.exercise("success", 1, 1, 1, "verified")

    def test_actual_sse_stream(self):
        self.exercise("stream", 1, 1, 1, "receiving", "verified")

    def test_one_shot_consumed_before_io(self):
        self.exercise("double-consume", 1, 0, 0, "blocked")

    def test_concurrent_prompt_cannot_borrow_answer(self):
        self.exercise("parallel", 1, 1, 1, "blocked", "verified")

    def test_previous_answer_is_refused(self):
        self.exercise("replay", 2, 1, 1, "verified", "declined")

    def test_lost_response_requires_new_permission(self):
        self.exercise("retry", 2, 2, 2, "unconfirmed", "verified")

    def test_changed_dispatch_before_read(self):
        for case in ["purpose", "recipient", "model", "session", "body",
                     "before-resolve", "before-rotate", "before-detach", "before-expiry", "before-purpose"]:
            with self.subTest(case=case):
                self.exercise(case, 1, 0, 0, "blocked")

    def test_source_failure_or_change_during_read(self):
        for case in ["rotate-during-read", "revoke-during-read", "purpose-during-read",
                     "wrong-tag", "missing", "failure"]:
            with self.subTest(case=case):
                self.exercise(case, 1, 1, 0, "blocked")

    def test_after_serialization_before_fetch(self):
        for case in ["last-revision", "last-expiry", "last-cancel"]:
            with self.subTest(case=case):
                self.exercise(case, 1, 1, 0, "blocked")

    def test_after_fetch_never_report_not_sent(self):
        for case in ["lost", "revoked-in-flight"]:
            with self.subTest(case=case):
                self.exercise(case, 1, 1, 1, "unconfirmed")


if __name__ == "__main__":
    unittest.main(verbosity=2)
