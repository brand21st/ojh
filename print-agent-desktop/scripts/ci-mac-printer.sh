#!/usr/bin/env bash
# Creates the CUPS queue "PostBusTest" on a macOS CI runner. CUPS on macOS refuses file://
# queues, so the queue prints to a local raw listener (scripts/ci-print-sink.py) that saves
# every job to /private/tmp/postbus-print for the real-print test to check.
set -euxo pipefail

out_dir=/private/tmp/postbus-print
mkdir -p "$out_dir"
nohup python3 "$(dirname "$0")/ci-print-sink.py" "$out_dir" > /tmp/postbus-print-sink.log 2>&1 &
for _ in $(seq 1 20); do
  nc -z 127.0.0.1 9100 && break
  sleep 0.5
done
nc -z 127.0.0.1 9100

generic=/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/PrintCore.framework/Versions/A/Resources/Generic.ppd
if [ -f "$generic" ]; then
  sudo lpadmin -p PostBusTest -E -v socket://127.0.0.1:9100 -P "$generic"
else
  sudo lpadmin -p PostBusTest -E -v socket://127.0.0.1:9100 -m everywhere
fi
sudo cupsenable PostBusTest
sudo cupsaccept PostBusTest
lpstat -t
lpoptions -p PostBusTest -l | head -20
