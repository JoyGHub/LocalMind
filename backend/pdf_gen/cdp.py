from __future__ import annotations

import base64
import hashlib
import json
import os
import platform
import re
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit


WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
DEVTOOLS_WS_RE = re.compile(r"DevTools listening on (ws://127\.0\.0\.1:\d+/[^\s]+)")


class CdpError(RuntimeError):
    """Raised when headless Chromium launch or CDP printToPDF fails."""


class _LoopbackWebSocket:
    """Minimal pure-stdlib RFC 6455 client for local 127.0.0.1 Chromium CDP sockets."""

    def __init__(self, ws_url: str, timeout: float = 15.0) -> None:
        parsed = urlsplit(ws_url)
        if parsed.scheme != "ws" or parsed.hostname not in {"127.0.0.1", "localhost"}:
            raise CdpError(f"Refusing non-loopback CDP WebSocket URL: {ws_url}")

        host = parsed.hostname
        port = parsed.port or 80
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        self._sock = socket.create_connection((host, port), timeout=timeout)
        self._sock.settimeout(timeout)
        self._buffer = bytearray()

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        request_lines = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self._sock.sendall(request_lines.encode("ascii"))

        header_bytes = self._recv_until(b"\r\n\r\n")
        header_text = header_bytes.decode("latin-1", errors="replace")
        first_line = header_text.split("\r\n", 1)[0]
        if "101" not in first_line:
            self.close()
            raise CdpError(f"CDP WebSocket handshake failed: {first_line}")

        expected_accept = base64.b64encode(
            hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        if expected_accept not in header_text:
            self.close()
            raise CdpError("CDP WebSocket handshake returned invalid Sec-WebSocket-Accept.")

    def _recv_exact(self, n: int) -> bytes:
        while len(self._buffer) < n:
            chunk = self._sock.recv(max(4096, n - len(self._buffer)))
            if not chunk:
                raise CdpError("CDP WebSocket connection closed unexpectedly.")
            self._buffer.extend(chunk)
        data = bytes(self._buffer[:n])
        del self._buffer[:n]
        return data

    def _recv_until(self, marker: bytes) -> bytes:
        while True:
            idx = self._buffer.find(marker)
            if idx != -1:
                end = idx + len(marker)
                data = bytes(self._buffer[:end])
                del self._buffer[:end]
                return data
            chunk = self._sock.recv(4096)
            if not chunk:
                raise CdpError("CDP WebSocket closed before handshake completed.")
            self._buffer.extend(chunk)
            if len(self._buffer) > 65536:
                raise CdpError("CDP WebSocket handshake header exceeded size limit.")

    def send_text(self, payload: str) -> None:
        raw = payload.encode("utf-8")
        self._send_frame(0x1, raw)

    def _send_frame(self, opcode: int, raw: bytes) -> None:
        header = bytearray([0x80 | (opcode & 0x0F)])
        length = len(raw)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))

        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(raw))
        self._sock.sendall(bytes(header) + masked)

    def recv_text(self, timeout: Optional[float] = None) -> str:
        if timeout is not None:
            self._sock.settimeout(timeout)

        fragments: List[bytes] = []
        while True:
            b1, b2 = self._recv_exact(2)
            fin = bool(b1 & 0x80)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]

            mask = self._recv_exact(4) if masked else b""
            payload = self._recv_exact(length) if length else b""
            if masked and payload:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))

            if opcode == 0x8:  # Close
                raise CdpError("CDP WebSocket closed by Chromium.")
            if opcode == 0x9:  # Ping -> reply Pong
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:  # Pong
                continue

            fragments.append(payload)
            if fin:
                return b"".join(fragments).decode("utf-8", errors="replace")

    def close(self) -> None:
        try:
            self._send_frame(0x8, b"")
        except Exception:
            pass
        try:
            self._sock.close()
        except Exception:
            pass


class _CdpSession:
    def __init__(self, ws: _LoopbackWebSocket) -> None:
        self._ws = ws
        self._next_id = 0
        self._events: List[Dict[str, Any]] = []

    def send(
        self,
        method: str,
        params: Optional[Dict[str, Any]] = None,
        *,
        session_id: Optional[str] = None,
        timeout: float = 20.0,
    ) -> Dict[str, Any]:
        self._next_id += 1
        req_id = self._next_id
        msg: Dict[str, Any] = {"id": req_id, "method": method}
        if params:
            msg["params"] = params
        if session_id:
            msg["sessionId"] = session_id

        self._ws.send_text(json.dumps(msg))
        deadline = time.monotonic() + timeout

        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CdpError(f"Timed out waiting for CDP response to {method}.")
            raw = self._ws.recv_text(timeout=remaining)
            data = json.loads(raw)
            if data.get("id") == req_id:
                if "error" in data:
                    err = data["error"]
                    err_msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                    raise CdpError(f"CDP {method} failed: {err_msg}")
                result = data.get("result")
                return result if isinstance(result, dict) else {}
            if "method" in data:
                self._events.append(data)

    def wait_for_event(
        self,
        event_name: str,
        *,
        session_id: Optional[str] = None,
        timeout: float = 5.0,
    ) -> bool:
        for idx, ev in enumerate(self._events):
            if ev.get("method") == event_name and (session_id is None or ev.get("sessionId") == session_id):
                del self._events[idx]
                return True

        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return False
            try:
                raw = self._ws.recv_text(timeout=remaining)
            except (socket.timeout, TimeoutError):
                return False
            data = json.loads(raw)
            if data.get("method") == event_name and (session_id is None or data.get("sessionId") == session_id):
                return True
            if "method" in data:
                self._events.append(data)


def _build_chromium_args(executable_path: str, user_data_dir: str, headless_flag: str) -> List[str]:
    args = [
        executable_path,
        headless_flag,
        "--remote-debugging-port=0",
        "--remote-debugging-address=127.0.0.1",
        f"--user-data-dir={user_data_dir}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-translate",
        "--disable-default-apps",
        "--disable-component-update",
        "--disable-breakpad",
        "--disable-dev-shm-usage",
        "--metrics-recording-only",
        "--mute-audio",
        "--hide-scrollbars",
        "about:blank",
    ]
    if platform.system().lower() == "linux" and hasattr(os, "geteuid") and os.geteuid() == 0:
        args.append("--no-sandbox")
    return args


def _launch_and_get_ws_url(
    executable_path: str,
    user_data_dir: str,
    *,
    headless_flag: str,
    timeout: float,
) -> tuple[subprocess.Popen[bytes], str, List[str]]:
    cmd = _build_chromium_args(executable_path, user_data_dir, headless_flag)
    creationflags = subprocess.CREATE_NO_WINDOW if platform.system().lower() == "windows" and hasattr(subprocess, "CREATE_NO_WINDOW") else 0

    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
    )

    ws_url_holder: Dict[str, Optional[str]] = {"url": None}
    stderr_lines: List[str] = []
    ready_event = threading.Event()

    def _read_stderr() -> None:
        assert proc.stderr is not None
        try:
            for raw_line in proc.stderr:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if line:
                    if len(stderr_lines) < 40:
                        stderr_lines.append(line)
                    match = DEVTOOLS_WS_RE.search(line)
                    if match and ws_url_holder["url"] is None:
                        ws_url_holder["url"] = match.group(1)
                        ready_event.set()
        except Exception:
            pass
        finally:
            ready_event.set()

    reader = threading.Thread(target=_read_stderr, daemon=True)
    reader.start()

    ready_event.wait(timeout=timeout)
    ws_url = ws_url_holder["url"]
    if ws_url:
        return proc, ws_url, stderr_lines

    # Fallback: check DevToolsActivePort file in user_data_dir
    port_file = os.path.join(user_data_dir, "DevToolsActivePort")
    if os.path.isfile(port_file):
        try:
            with open(port_file, "r", encoding="utf-8") as fh:
                lines = [ln.strip() for ln in fh.read().splitlines() if ln.strip()]
            if len(lines) >= 2:
                return proc, f"ws://127.0.0.1:{lines[0]}{lines[1]}", stderr_lines
        except OSError:
            pass

    _terminate_process(proc)
    tail = " | ".join(stderr_lines[-5:]) if stderr_lines else "no stderr output"
    raise CdpError(f"Failed to start headless browser ({headless_flag}): {tail}")


def _terminate_process(proc: Optional[subprocess.Popen[bytes]]) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass
    except Exception:
        pass
    try:
        if proc.stderr:
            proc.stderr.close()
    except Exception:
        pass


def render_html_to_pdf_bytes(
    executable_path: str,
    html: str,
    *,
    paper_width_in: float = 8.27,
    paper_height_in: float = 11.69,
    landscape: bool = False,
    margin_top_in: float = 0.63,
    margin_bottom_in: float = 0.63,
    margin_left_in: float = 0.63,
    margin_right_in: float = 0.63,
    print_background: bool = True,
    timeout_seconds: float = 30.0,
) -> bytes:
    """Render self-contained HTML to native vector PDF bytes using headless Chromium CDP."""
    temp_dir = tempfile.mkdtemp(prefix="localmind_pdf_")
    proc: Optional[subprocess.Popen[bytes]] = None
    ws: Optional[_LoopbackWebSocket] = None
    deadline = time.monotonic() + timeout_seconds

    try:
        launch_timeout = min(12.0, max(4.0, timeout_seconds * 0.4))
        try:
            proc, ws_url, _ = _launch_and_get_ws_url(
                executable_path,
                temp_dir,
                headless_flag="--headless=new",
                timeout=launch_timeout,
            )
        except CdpError:
            # Older Chromium builds only support legacy --headless
            proc, ws_url, _ = _launch_and_get_ws_url(
                executable_path,
                temp_dir,
                headless_flag="--headless",
                timeout=launch_timeout,
            )

        remaining = max(3.0, deadline - time.monotonic())
        ws = _LoopbackWebSocket(ws_url, timeout=remaining)
        cdp = _CdpSession(ws)

        target_res = cdp.send("Target.createTarget", {"url": "about:blank"}, timeout=remaining)
        target_id = target_res.get("targetId")
        if not target_id:
            raise CdpError("Chromium did not return a targetId for Target.createTarget.")

        attach_res = cdp.send(
            "Target.attachToTarget",
            {"targetId": target_id, "flatten": True},
            timeout=max(3.0, deadline - time.monotonic()),
        )
        session_id = attach_res.get("sessionId")
        if not session_id:
            raise CdpError("Chromium did not return a sessionId for Target.attachToTarget.")

        cdp.send("Page.enable", session_id=session_id, timeout=5.0)
        # Hard-disable JavaScript execution inside the rendered HTML page.
        cdp.send("Emulation.setScriptExecutionDisabled", {"value": True}, session_id=session_id, timeout=5.0)

        frame_tree = cdp.send("Page.getFrameTree", session_id=session_id, timeout=5.0)
        frame_id = frame_tree.get("frameTree", {}).get("frame", {}).get("id")
        if not frame_id:
            raise CdpError("Chromium did not return a root frameId.")

        cdp.send(
            "Page.setDocumentContent",
            {"frameId": frame_id, "html": html},
            session_id=session_id,
            timeout=max(5.0, deadline - time.monotonic()),
        )

        # Wait briefly for loadEventFired (all images are inlined as data URIs, so this is fast).
        cdp.wait_for_event("Page.loadEventFired", session_id=session_id, timeout=min(4.0, max(1.0, deadline - time.monotonic())))

        print_res = cdp.send(
            "Page.printToPDF",
            {
                "landscape": bool(landscape),
                "displayHeaderFooter": False,
                "printBackground": bool(print_background),
                "paperWidth": float(paper_width_in),
                "paperHeight": float(paper_height_in),
                "marginTop": float(margin_top_in),
                "marginBottom": float(margin_bottom_in),
                "marginLeft": float(margin_left_in),
                "marginRight": float(margin_right_in),
                "preferCSSPageSize": False,
                "transferMode": "ReturnAsBase64",
            },
            session_id=session_id,
            timeout=max(5.0, deadline - time.monotonic()),
        )

        pdf_b64 = print_res.get("data")
        if not isinstance(pdf_b64, str) or not pdf_b64:
            raise CdpError("Chromium Page.printToPDF returned empty PDF data.")

        try:
            cdp.send("Target.closeTarget", {"targetId": target_id}, timeout=2.0)
        except Exception:
            pass

        return base64.b64decode(pdf_b64)
    except CdpError:
        raise
    except (socket.timeout, TimeoutError) as exc:
        raise CdpError(f"PDF generation timed out after {int(timeout_seconds)}s.") from exc
    except Exception as exc:
        raise CdpError(f"Headless browser PDF rendering failed: {exc}") from exc
    finally:
        if ws is not None:
            ws.close()
        _terminate_process(proc)
        shutil.rmtree(temp_dir, ignore_errors=True)
