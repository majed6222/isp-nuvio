#!/data/data/com.termux/files/usr/bin/bash
# auto-setup.sh - run ONCE:  bash ~/repo/addon/auto-setup.sh
# After this, Android itself starts the update check every 30 minutes, even when Termux is closed
# and after the phone restarts (Android job scheduler, needs the free "Termux:API" app).
# On a new network (or every 12 hours) it updates Dhaka Movie by itself.

chmod +x "$HOME/repo/addon/auto.sh"
echo "Installing tools..."
pkg install -y termux-api util-linux >/dev/null 2>&1 || pkg install -y termux-api util-linux

if timeout 20 termux-job-scheduler --pending >/dev/null 2>&1; then
  termux-job-scheduler --cancel --job-id 6222 >/dev/null 2>&1   # only this project's job, never the others
  termux-job-scheduler --job-id 6222 --script "$HOME/repo/addon/auto.sh" \
    --period-ms 900000 --network any --persisted true --battery-not-low false >/dev/null
  # no longer needed: the old way that needed Termux open
  crontab -l 2>/dev/null | grep -v 'addon/auto.sh' | crontab - 2>/dev/null
  echo
  echo "DONE. Android will run the check every 30 minutes, even with Termux closed."
else
  echo
  echo "The Termux:API app is missing. Install it from the same place you got Termux"
  echo "(F-Droid: search Termux:API), open it once, then run this again:"
  echo "   bash ~/repo/addon/auto-setup.sh"
  exit 1
fi
echo "To see what it did:  tail -n 30 ~/dhaka-auto.log"
