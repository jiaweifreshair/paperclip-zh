"""Exercise the real pinned Mem0 and Qdrant in a persistent child process."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
from uuid import uuid4


WORKER = Path(__file__).with_name("worker.py")


def memory(text):
    return {"id": str(uuid4()), "text": text}


def ask(memories, query="登录验证码过期后怎么办", owner="a" * 64):
    return {"owner": owner, "memories": memories, "query": query}


def run_batch(requests):
    wire = b"".join(
        (item if isinstance(item, bytes) else json.dumps(item, ensure_ascii=False).encode()) + b"\n"
        for item in requests
    )
    absent = WORKER.parent / ("unused-" + str(uuid4()))
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-u", str(WORKER)],
        input=wire,
        capture_output=True,
        timeout=45,
        env={"HOME": str(absent), "MEM0_DIR": str(absent), "MEM0_TELEMETRY": "true"},
    )
    if result.returncode or result.stderr or absent.exists():
        raise AssertionError("worker crashed, wrote logs or used the ambient home directory")
    return [json.loads(line) for line in result.stdout.splitlines()]


class WorkerTest(unittest.TestCase):
    def test_sdk_side_effects_are_denied(self):
        guard = runpy.run_path(str(WORKER))["offline"]
        for event, args in [
            ("open", ("config.json", None, os.O_CREAT)),
            ("open", ("history.db", None, os.O_RDWR)),
            ("os.mkdir", ()), ("os.rename", ()), ("sqlite3.connect", ()),
            ("socket.connect", ()), ("socket.getaddrinfo", ()), ("subprocess.Popen", ()),
        ]:
            with self.assertRaises(PermissionError, msg=event):
                guard(event, args)
        guard("open", ("module.py", None, os.O_RDONLY))

    def test_chinese_recall_is_scoped_to_each_request(self):
        login = memory("登录验证码过期时，提示刷新，保留账号。")
        billing = memory("报销材料需要附上发票原件。")
        second_user = memory("我希望登录验证码过期后自动刷新。")
        deploy = memory("灰度发布使用 Canary，先验证监控再继续。")
        results = run_batch([
            ask([billing, login]),
            ask([billing], owner="b" * 64),
            ask([second_user], owner="b" * 64),
            ask([billing]),  # first user's login memory has since been revoked
            ask([]),
            ask([login, billing], "准备报销材料"),
            ask([billing, deploy], "CANARY"),
        ])
        self.assertEqual(results, [
            {"ids": [login["id"]]}, {"ids": []}, {"ids": [second_user["id"]]},
            {"ids": []}, {"ids": []}, {"ids": [billing["id"]]}, {"ids": [deploy["id"]]},
        ])

    def test_limits_sanitized_errors_and_framing(self):
        records = [memory(f"登录验证码刷新规范第{i}条") for i in range(50)]
        invalid = [
            b"not-json", b"\xff", b"x" * 300000, ask([memory("x" * 181)]),
            ask([memory("")]), ask([{"id": "not-a-uuid", "text": "secret"}]),
            ask([records[0], records[0]]), ask(records + [memory("额外记录")]),
            ask([], query=""), ask([], owner="invalid"), {**ask([]), "api_key": "secret"},
        ]
        *errors, valid = run_batch([*invalid, ask(records)])
        self.assertEqual(errors, [{"error": True}] * len(invalid))
        self.assertEqual(set(valid), {"ids"})
        self.assertEqual(len(valid["ids"]), 5)
        self.assertEqual(len(set(valid["ids"])), 5)
        self.assertTrue(set(valid["ids"]) <= {r["id"] for r in records})


if __name__ == "__main__":
    unittest.main()
