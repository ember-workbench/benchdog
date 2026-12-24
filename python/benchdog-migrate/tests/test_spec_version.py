from pathlib import Path

import benchdog_migrate

SPEC = Path(__file__).resolve().parents[3] / "spec"


def test_migrate_spec_version_matches_the_migrate_version_file() -> None:
    assert (SPEC / "MIGRATE_VERSION").read_text().strip() == benchdog_migrate.MIGRATE_SPEC_VERSION
