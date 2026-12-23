"""Private stdio lifetime protocol for the PaperLens tray application."""
from __future__ import annotations

import argparse
import os
import sys
import threading
from pathlib import Path

BASE = Path(__file__).resolve().parent
# The unpacked runtime is relocatable. Never use the copied venv launcher,
# whose pyvenv.cfg still names the computer on which it was created.
DEPENDENCIES = BASE.parent / ".runtime" / "venv" / "Lib" / "site-packages"
sys.path[:0] = [str(BASE), str(DEPENDENCIES)]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--lan", action="store_true")
    parser.add_argument("--managed", action="store_true")
    args = parser.parse_args()
    host = "0.0.0.0" if args.lan else "127.0.0.1"
    os.environ["PAPERLENS_HOST"] = host
    os.environ["PAPERLENS_PORT"] = str(args.port)
    import uvicorn
    from app.main import create_app

    config = uvicorn.Config(create_app(), host=host, port=args.port, access_log=False,
                            log_level="warning", timeout_graceful_shutdown=8)
    server = uvicorn.Server(config)
    if args.managed:
        def watch_owner() -> None:
            # EOF also covers a tray crash or Windows logoff. No shutdown route
            # is exposed via HTTP to the iPad or other LAN clients.
            try:
                os.read(0, 1)
            finally:
                server.should_exit = True

        threading.Thread(target=watch_owner, name="paperlens-owner", daemon=True).start()
    server.run()


if __name__ == "__main__":
    main()
