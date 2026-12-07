"""Tiny raw-print (port 9100) listener for CI: saves every job it receives to OUT_DIR/job-N.prn.

CUPS on macOS refuses file:// queues, so the CI test queue prints to socket://127.0.0.1:9100.
"""
import os
import socket
import sys

out_dir = sys.argv[1]
os.makedirs(out_dir, exist_ok=True)
server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(("127.0.0.1", 9100))
server.listen(5)
count = 0
while True:
    conn, _ = server.accept()
    count += 1
    path = os.path.join(out_dir, f"job-{count}.prn")
    with conn, open(path, "wb") as out:
        while True:
            chunk = conn.recv(65536)
            if not chunk:
                break
            out.write(chunk)
