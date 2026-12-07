#!/usr/bin/env bash
# Creates the CUPS queue "PostBusTest" on a macOS CI runner. It writes every job to
# /private/tmp/postbus-print/out.prn so the real-print test can check the output.
set -euxo pipefail

out_dir=/private/tmp/postbus-print
sudo mkdir -p "$out_dir"
sudo chmod 777 "$out_dir"

conf=/etc/cups/cups-files.conf
# Leading newline: the stock file may not end with one, and the directive must be its own line.
grep -q '^FileDevice Yes' "$conf" || printf '\nFileDevice Yes\n' | sudo tee -a "$conf"
grep -q '^Sandboxing Relaxed' "$conf" || printf 'Sandboxing Relaxed\n' | sudo tee -a "$conf"
sudo tail -5 "$conf"
sudo launchctl kickstart -k system/org.cups.cupsd || {
  sudo launchctl stop org.cups.cupsd || true
  sudo launchctl start org.cups.cupsd || true
}
for _ in $(seq 1 20); do
  lpstat -r 2>/dev/null | grep -q "is running" && break
  sleep 1
done
lpstat -r

generic=/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/PrintCore.framework/Versions/A/Resources/Generic.ppd
if [ -f "$generic" ]; then
  sudo lpadmin -p PostBusTest -E -v "file://$out_dir/out.prn" -P "$generic"
else
  sudo lpadmin -p PostBusTest -E -v "file://$out_dir/out.prn" -m raw
fi
sudo cupsenable PostBusTest
sudo cupsaccept PostBusTest
lpstat -t
lpoptions -p PostBusTest -l | head -20
