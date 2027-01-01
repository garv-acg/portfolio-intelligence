"""One password for the whole API.

The Netlify password protects the web pages only; this protects the API itself.
Set API_PASSWORD wherever the API runs. The browser asks for it once and sends
it with each request, so it is never written into the published files.
"""
from __future__ import annotations

import hmac
import os

from fastapi import Request
from fastapi.responses import JSONResponse

OPEN_PATHS = {"/api/health"}


async def require_password(request: Request, call_next):
    if request.method == "OPTIONS" or request.url.path.rstrip("/") in OPEN_PATHS:
        return await call_next(request)

    password = os.environ.get("API_PASSWORD", "").strip()
    if not password:
        # On Render, a missing setting must not leave the API open.
        if os.environ.get("RENDER"):
            return JSONResponse({"detail": "The API has no password set. Add API_PASSWORD in Render."}, status_code=503)
        return await call_next(request)

    scheme, _, given = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not hmac.compare_digest(given.encode(), password.encode()):
        return JSONResponse({"detail": "Wrong or missing password."}, status_code=401)
    return await call_next(request)
