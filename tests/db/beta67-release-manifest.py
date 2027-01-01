"""Static review-only integrity test. Never connects to a database."""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CANDIDATES = ROOT / "supabase/release-candidates"
AUTOMATIC = ROOT / "supabase/migrations"
MANIFEST = CANDIDATES / "beta67-manifest.json"
# Pins from #89 exact green candidate e104e702, not calculated from the manifest.
EXPECTED = [
    [
        "20270101075100_event_waitlist.sql",
        "faee1b5f4ab51454269705f0f2163b034ca97099",
        "ccf996cb30113c625d400b654cb748215e7cbf7e213fe0dc22a94a8fc95cfb80"
    ],
    [
        "20270101080000_photo_like_quota_after_insert.sql",
        "10d0ea1c26ef3d30d0b6f7ac5e7303e80444312f",
        "22191d30c99ab4e8030b654f0781f80282cba1d5421d69fea8f867cd53170602"
    ],
    [
        "20270101084000_unified_contact_on_accept.sql",
        "11b5e2a6870a140434294a6f6ae19c9e0b8e6266",
        "876a2d5a54bd446b76b198f40d4d3f906507e6fdf393f4f1c2ec957a60dba9fc"
    ],
    [
        "20270101094000_member_education.sql",
        "74a63fcbc280eaeaf2b8b141d307038b95e53652",
        "ccc8b787caa3d4ffd7ddabbe4e3ff1629b1ec2cc8161a52a6f9f09901f70ae67"
    ]
]
BOUNDARY = re.compile(r"(?im)^[ \t]*(?:begin(?: isolation level read committed)?|commit|rollback|end transaction|start transaction|abort)[ \t]*;[ \t]*$")

def checks(path, git_blob, sha256):
    content = path.read_bytes()
    assert hashlib.sha1(b"blob " + str(len(content)).encode() + b"\0" + content).hexdigest() == git_blob, f"Git blob drift: {path.name}"
    assert hashlib.sha256(content).hexdigest() == sha256, f"SHA256 drift: {path.name}"
    text = content.decode("utf-8")
    boundaries = list(BOUNDARY.finditer(text))
    assert [m.group().strip().lower() for m in boundaries] == ["begin;", "commit;"], f"Unexpected transaction boundaries: {path.name}"
    outside = text[:boundaries[0].start()] + text[boundaries[-1].end():]
    assert all(not line.strip() or line.lstrip().startswith("--") for line in outside.splitlines()), f"Unreviewed SQL outside transaction: {path.name}"

def main():
    manifest = json.loads(MANIFEST.read_text())
    assert manifest["schema_version"] == 1
    assert manifest["reference_combined_commit"] == "e104e702af955477d221c029e3c91810c70af669"
    assert manifest["reference_rehearsal_commit"] == "0b29b5c87843dfdb54284f6c3fffe63579786d1b"
    entries = manifest["candidates"]
    assert len(entries) == len(EXPECTED) == 4
    versions = []
    for entry, (name, blob, sha256) in zip(entries, EXPECTED):
        assert entry == {"path": "supabase/release-candidates/" + name, "version": name[:14], "git_blob": blob, "sha256": sha256}, f"Manifest drift: {name}"
        path = ROOT / entry["path"]
        assert path.resolve().parent == CANDIDATES.resolve() and not path.is_symlink()
        checks(path, blob, sha256)
        versions.append(entry["version"])
    assert versions == sorted(set(versions))
    # No colliding versions or byte-identical copies in automatic migrations.
    for path in AUTOMATIC.rglob("*.sql"):
        assert not any(path.name.startswith(v + "_") for v in versions), f"Automatic migration version collision: {path.name}"
        assert hashlib.sha256(path.read_bytes()).hexdigest() not in {e["sha256"] for e in entries}, f"Candidate copied into automatic migrations: {path.name}"
    for v in versions:
        assert len(list(CANDIDATES.glob(v + "_*.sql"))) == 1, f"Duplicate release candidate version: {v}"
    # Original draft and any independently integrated test-only snapshots remain
    # references, not extra canonical migrations. Catch divergence once #89 is combined.
    checks(ROOT / "supabase/drafts/photo_like_quota_after_insert.sql", EXPECTED[1][1], EXPECTED[1][2])
    pin_dir = ROOT / "tests/db/beta67-release-inputs"
    if pin_dir.exists():
        for i in (2, 3):
            name, blob, sha256 = EXPECTED[i]
            checks(pin_dir / name, blob, sha256)
    print("PASS: four exact canonical candidate blobs, SHA256, order, original transaction boundaries, no automatic migration collision")
if __name__ == "__main__":
    main()
