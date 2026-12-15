# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Starts the server: python -m sdu"""
import uvicorn

from . import config
from .app import create_app


def main() -> None:
    cfg = config.load()
    app = create_app(cfg)
    ssl = {"ssl_certfile": cfg.tls_cert, "ssl_keyfile": cfg.tls_key} if cfg.tls_cert and cfg.tls_key else {}
    uvicorn.run(
        app, host="0.0.0.0", port=cfg.port, access_log=False, proxy_headers=True,
        forwarded_allow_ips="*", timeout_keep_alive=30, log_level="warning", **ssl,
    )


if __name__ == "__main__":
    main()
