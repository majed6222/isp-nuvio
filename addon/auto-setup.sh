#!/data/data/com.termux/files/usr/bin/bash
# auto-setup.sh - run ONCE:  bash ~/repo/addon/auto-setup.sh
# After this, the phone checks the network every 30 minutes and updates Dhaka Movie by itself
# whenever you move to another network (or every 12 hours).

echo "Installing the scheduler..."
pkg install -y cronie termux-services >/dev/null 2>&1 || pkg install -y cronie termux-services

chmod +x "$HOME/repo/addon/auto.sh"
LINE="*/30 * * * * bash $HOME/repo/addon/auto.sh"
( crontab -l 2>/dev/null | grep -v 'addon/auto.sh'; echo "$LINE" ) | crontab -

# start now, and also every time Termux opens
pgrep crond >/dev/null || crond
sv-enable crond >/dev/null 2>&1
grep -q 'pgrep crond' "$HOME/.bashrc" 2>/dev/null || echo 'pgrep crond >/dev/null || crond' >> "$HOME/.bashrc"

echo
echo "DONE. Automatic updates are on."
echo "Every 30 minutes the phone checks the network; on a new network it updates by itself."
echo "To see what it did:  tail -n 30 ~/dhaka-auto.log"
echo "The first check runs within 30 minutes."
