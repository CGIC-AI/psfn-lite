"""Standalone Hermes-profile worker for Lite-initiated hosted free-time turns.

Run with `HERMES_HOME` pointing at the bound Hermes profile (or pass `--home`):

    HERMES_HOME=~/.hermes/profiles/<name> python3 -m psfn_lite.free_time_worker

This loads the profile's `.env`, verifies `config.yaml` and `psfn-lite.json`,
initializes the `psfn_lite` plugin hooks for that profile, and runs the
`FreeTimeHost` polling loop until SIGINT/SIGTERM. It starts no cron and holds
no duplicate schedule: Lite retains chooser, timing, privacy, continuity, rest
and budgets.
"""

import argparse
import logging
import os
import signal
import sys
import threading
from pathlib import Path

from . import runtime
from .config import Config, ConfigError, ownership_issues

logger = logging.getLogger(__name__)


def _load_dotenv_into_env(home: Path) -> None:
    env_file = home / ".env"
    if not env_file.is_file():
        return
    try:
        from dotenv import load_dotenv

        load_dotenv(dotenv_path=str(env_file), override=False)
    except Exception:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, value = stripped.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def run_worker(home: str, *, once: bool = False, wait_ms: int = 0) -> int:
    profile_home = Path(home).expanduser().resolve()
    os.environ["HERMES_HOME"] = str(profile_home)
    _load_dotenv_into_env(profile_home)

    from plugins.memory import load_memory_provider

    hermes_cfg = runtime.hermes_config()
    issues = ownership_issues(hermes_cfg)
    if issues:
        logger.error("psfn_lite free-time worker refused: %s", "; ".join(issues))
        return 2
    try:
        config = Config.load(profile_home)
    except ConfigError as error:
        logger.error("psfn_lite free-time worker config error: %s", error)
        return 2
    if config.free_time is None:
        logger.error("psfn_lite free-time worker: free_time is not enabled in psfn-lite.json")
        return 2

    provider = load_memory_provider("psfn_lite")
    if provider is None:
        logger.error("psfn_lite free-time worker: could not load psfn_lite memory provider")
        return 1
    provider.initialize("psfn-free-time-worker", hermes_home=str(profile_home), platform="free_time")

    drv = getattr(provider, "_driver", None)
    host = None if drv is None else drv.free_time
    if host is None:
        logger.error("psfn_lite free-time worker: driver has no free_time host configured")
        return 2

    if once:
        host.stop()
        host.claim_once(wait_ms=wait_ms)
        return 0

    stop = threading.Event()

    def _on_signal(_signum, _frame):
        stop.set()

    signal.signal(signal.SIGINT, _on_signal)
    signal.signal(signal.SIGTERM, _on_signal)
    host.start()
    try:
        while not stop.wait(0.5):
            pass
    finally:
        host.stop()
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Run the PSFN Lite hosted free-time worker for a bound Hermes profile.")
    parser.add_argument("--home", default=os.environ.get("HERMES_HOME", ""), help="Bound Hermes profile directory (defaults to HERMES_HOME).")
    parser.add_argument("--once", action="store_true", help="Claim and run at most one waiting free-time turn, then exit.")
    parser.add_argument("--wait-ms", type=int, default=0, help="Long-poll wait in milliseconds for --once mode.")
    args = parser.parse_args(argv)
    if not args.home:
        parser.error("--home or HERMES_HOME is required")
    return run_worker(args.home, once=args.once, wait_ms=args.wait_ms)


if __name__ == "__main__":
    sys.exit(main())
