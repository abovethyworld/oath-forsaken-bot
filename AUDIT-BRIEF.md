# Consult: independent security audit of the Oath Forsaken Discord bot

You are the second pair of eyes on a security audit. The bot (Elder of
the Forsaken) runs a live Discord server that launched today. Your job:
attack-review the code and the deploy chain, and report what a real
attacker could do. Read-only: change nothing, commit nothing.

## Setup

- Clone https://github.com/abovethyworld/oath-forsaken-bot.git fresh
  into ~/work/bot-security-audit (it is a public repo).
- Also run `npm audit` in the clone and save the full output.
- Write your report to ~/work/bot-security-audit/security-audit-report.md
  and stop when it exists.

## Already verified by the lead auditor (do not redo, build on it)

- Full git history scanned: no real secrets ever committed (only
  placeholders in .env.example, setup script echoes, and code that
  reads a token line). Discord-token regex: 0 hits across all refs.
- No eval, Function constructor, child_process, exec or spawn anywhere
  in src/. Container runs as USER node. .dockerignore excludes .env,
  data and .git, so the published image carries no secrets.
- Slash commands are gated (Administrator for setup, ModerateMembers
  for warn/strike, isStaff in handlers). Application approve/deny,
  CC checklist, website-controls and staff-link buttons check isStaff
  or the CC Updater role. The bump button has no clicker check.
- Plugin connect codes: crypto.randomBytes(24), stored SHA-256
  hashed, one live code per member, revocable (src/plugin-connect.js).
- The bot still holds ADMINISTRATOR in the live server (known, the
  lead auditor is reporting it as the top blast-radius finding).
- GitHub: repo is public, secret scanning and push protection are on,
  Dependabot security updates are off, main has no branch protection,
  and every push to main auto-deploys to production. GHCR image is
  public.

## Your attack list

1. Interaction surface: every slash command, button, select and modal
   handler. For each state-changing handler, is the clicker actually
   authorized, or only the command that posted the component? Any
   handler where a plain member can drive a staff action, act on
   another member's flow, or replay/double-submit past the locks?
2. Input handling: RSNs, modal text, poll options, bounty names,
   suggestion text, team names. Where does untrusted text land -
   file paths, JSON keys, URLs, embed fields, regexes? Look for path
   traversal, prototype pollution via parsed JSON merges, ReDoS,
   and anything that can crash the process (unhandled throw = the
   whole bot dies = denial of service on a live server).
3. The JSON data stores (src/store.js and every data/*.json writer):
   corruption, lost-update races, partial writes, and whether a
   crafted value in one store can poison another flow.
4. Outbound calls: Wise Old Man, RuneProfile, the card API, Google
   Calendar, the website exporter inputs. Anywhere a member-supplied
   string becomes part of a URL or request (SSRF, header injection),
   and how API failures are handled (do error replies leak internals,
   tokens, file paths, stack traces?).
5. Deploy chain: .github/workflows/*, Dockerfile, deploy/*.sh and the
   autodeploy service/timer. Token scopes, unpinned actions, the
   rollback path, and what a malicious push to main could do before
   anyone notices.
6. Discord-specific abuse: permission escalation through the bot's
   own features (role assignment flows, seniority sync, membership
   standing writes), mention injection (@everyone or role pings
   smuggled into bot-posted text built from member input), and
   webhook or panel spoofing.
7. Anything else you find. You are encouraged to try to break your
   own assumptions about the items marked verified above - if you
   find a hole in one, that is the most valuable thing you can report.

## Report shape

- Findings sorted by severity (critical / high / medium / low), each
  with: what it is, file and line, how an attacker uses it, and the
  smallest fix.
- Mark each finding CONFIRMED (you traced the full path in code) or
  SUSPECTED (plausible, needs a live test). No finding without a
  file and line.
- A short section of improvement ideas beyond security (reliability,
  operability) if any strike you.
- The npm audit summary verbatim at the end.

When the report file exists, STOP and report its path and your three
most important findings in one short paragraph each. No polishing,
no extra exploring after the report lands.
