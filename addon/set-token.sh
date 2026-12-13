#!/data/data/com.termux/files/usr/bin/bash
# Put a new GitHub token on the phone (after GitHub's "token is expiring" mail and Regenerate).
# Run: bash ~/repo/addon/set-token.sh   — paste the new token when asked (it is not shown on screen).
read -r -s -p "New GitHub token (paste, then Enter): " TOK; echo
TOK=$(echo "$TOK" | tr -d ' \r\n')
if [ -z "$TOK" ]; then echo "No token given, nothing changed."; exit 1; fi
cd "$HOME/repo" || { echo "~/repo not found"; exit 1; }
URL=$(git remote get-url origin)
# 1) token inside the remote address (https://user:TOKEN@github.com/...)
if echo "$URL" | grep -q '@github.com'; then
  NEW=$(echo "$URL" | sed -E "s#https://[^@]*@github.com#https://majed6222:$TOK@github.com#")
  git remote set-url origin "$NEW"
else
  # 2) git's credential store
  git config --global credential.helper store
  touch "$HOME/.git-credentials"; chmod 600 "$HOME/.git-credentials"
  grep -v 'github.com' "$HOME/.git-credentials" > "$HOME/.git-credentials.tmp" 2>/dev/null
  echo "https://majed6222:$TOK@github.com" >> "$HOME/.git-credentials.tmp"
  mv "$HOME/.git-credentials.tmp" "$HOME/.git-credentials"
fi
# 3) also replace an old token kept in ~/.git-credentials, if any
if [ -f "$HOME/.git-credentials" ] && grep -q 'github.com' "$HOME/.git-credentials"; then
  sed -i -E "s#https://[^@]*@github.com#https://majed6222:$TOK@github.com#" "$HOME/.git-credentials"
fi
# test: read, then a push of GitHub's own latest commit (changes nothing, but needs write access)
if ! git fetch -q origin main 2>"$HOME/.tok.err"; then echo "Reading failed:"; sed 's/github_pat_[A-Za-z0-9_]*/TOKEN/g' "$HOME/.tok.err" | tail -3; exit 1; fi
if git push --dry-run origin FETCH_HEAD:refs/heads/main 2>"$HOME/.tok.err"; then echo "OK: the new token works. Nothing else to do."
else echo "Push test failed:"; sed 's/github_pat_[A-Za-z0-9_]*/TOKEN/g' "$HOME/.tok.err" | tail -3; fi
rm -f "$HOME/.tok.err"
