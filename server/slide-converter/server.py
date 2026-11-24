"""Convert a slide deck to PDF inside the isolated converter container."""
import os
import signal
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

MAX_INPUT = 25 * 1024 * 1024
MAX_OUTPUT = 60 * 1024 * 1024
SLIDE_TYPES = {"ppt", "pptx", "odp"}


class Converter(BaseHTTPRequestHandler):
    def do_POST(self):
        suffix = self.path.removeprefix("/convert/")
        if not self.path.startswith("/convert/") or suffix not in SLIDE_TYPES:
            self.send_error(404)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400)
            return
        if not 0 < size <= MAX_INPUT:
            self.send_error(413)
            return
        self.connection.settimeout(15)
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            source = directory / f"deck.{suffix}"
            with source.open("wb") as file:
                remaining = size
                while remaining:
                    chunk = self.rfile.read(min(remaining, 262144))
                    if not chunk:
                        self.send_error(400)
                        return
                    file.write(chunk)
                    remaining -= len(chunk)
            profile = directory / "profile"
            (profile / "user").mkdir(parents=True)
            (profile / "user" / "registrymodifications.xcu").write_text(
                '<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry">'
                '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
                '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
                '</item></oor:items>',
                encoding="utf-8",
            )
            with subprocess.Popen(
                ["soffice", f"-env:UserInstallation={profile.as_uri()}", "--headless",
                 "--convert-to", "pdf:impress_pdf_Export", "--outdir", temp, str(source)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
            ) as process:
                try:
                    process.wait(timeout=35)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    self.send_error(504)
                    return
            pdf = directory / "deck.pdf"
            if process.returncode or not pdf.is_file() or not 0 < pdf.stat().st_size <= MAX_OUTPUT:
                self.send_error(422)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(pdf.stat().st_size))
            self.end_headers()
            with pdf.open("rb") as file:
                while chunk := file.read(262144):
                    self.wfile.write(chunk)


HTTPServer(("0.0.0.0", 8080), Converter).serve_forever()
