"""Reproduce ADR-0066 inputs from the selected Git tree. Run from the repository root."""
import hashlib
import json
import subprocess
from pathlib import Path

BASE = "9033ae067ecf8606f061ca7d650b33a9be9b4d38"
CONTRACT = "ADR-0066"


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args])


def document(path):
    return json.loads(git("show", f"{BASE}:{path}"))


def save(path, value):
    data = (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()
    Path(path).write_bytes(data)
    print(f"{path}  sha256={hashlib.sha256(data).hexdigest()}")


def entry(path):
    raw = git("ls-tree", BASE, "--", path).decode().rstrip("\n")
    metadata, name = raw.split("\t")
    mode, kind, blob = metadata.split()
    assert name == path and kind == "blob" and mode in ("100644", "100755")
    data = git("cat-file", "blob", blob).decode("utf-8").replace("\r\n", "\n").encode()
    return dict(path=path, mode=mode, blob=blob, sha256_utf8_lf=hashlib.sha256(data).hexdigest())


scope = document("plans/yxx-current-readiness-scope.v3.json")
states = [item["path"] for item in scope["files"] if not item["path"].startswith("database/migrations/")]
defaults = [item["path"] for item in scope["default_files"]]
migrations = git("ls-tree", "-r", "--name-only", BASE, "--", "database/migrations").decode().splitlines()
assert len(migrations) == 63 and all(path.endswith(".sql") for path in migrations)
assert len(states) == 7 and states[-1] == '.gitignore' and len(defaults) == 2
scope.update(contract=CONTRACT, base_head=BASE, base_tree=git("rev-parse", BASE + "^{tree}").decode().strip(),
             files=[entry(path) for path in migrations + states],
             default_files=[entry(path) for path in defaults])
save("plans/yxx-current-readiness-scope.v4.json", scope)

acceptance = document("plans/yxx-current-readiness-acceptance.v3.json")
registry = [item["path"] for item in document("plans/typescript-migration/test-routing.json")["entries"]]
historical = acceptance["historical_registered_files"]
assert len(registry) == len(set(registry)) and set(historical) <= set(registry)
acceptance.update(contract=CONTRACT, current_files=sorted(set(registry) - set(historical)))
save("plans/yxx-current-readiness-acceptance.v4.json", acceptance)
print(f"{BASE} tree={scope['base_tree']} SQL={len(migrations)} states={len(states)-1} defaults={len(defaults)} "
      f"checkout=1 current={len(acceptance['current_files'])} historical={len(historical)}")
