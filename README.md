# Oath Forsaken Bot

The Discord bot for [Oath Forsaken](https://oathforsaken.cc), an Old School RuneScape clan. It runs the server's day-to-day work: membership applications, tenure ranks, weekly competitions, bounties, and the stat cards members post in chat.

![Collection log card posted by the bot](docs/collection-log-card.png)

## Features

- **Applications** — Members apply through a panel in Discord. Staff approval sets their standing, roles, and starting rank.
- **Ranks** — Tenure roles from Initiate to Godslayer, assigned from time in the clan, plus a hand-picked top rank.
- **Competitions** — Skill, Boss, and Raid of the Week, tracked through Wise Old Man, with winner roles and in-game titles.
- **Cards** — Profile, character, collection log, boss, gains, and dry-streak cards, rendered on request.
- **Bounties** — A rotating bounty board that members claim from and get verified.
- **Staff tools** — One conversation system for Contact Staff and modmail, a checklist for in-game rank changes, and automatic drift checks against Wise Old Man.

## Commands

| Command | What it does |
| --- | --- |
| `/profile` | Posts the profile card for you or another player. |
| `/character` | Posts the character card for you or another player, and opens the maker on your own. |
| `/skills` | Posts the skill levels card for you or another player. |
| `/total` | Posts the in-game skills tab card for you or another player. |
| `/gains` | Posts the XP and KC gained over the last day, week, month, or year. |
| `/compare` | Compares two players on one card. |
| `/kc` | Posts the kill count and collection log card for a boss. |
| `/clog` | Posts your collection log card, or one page of it. |
| `/dry` | Posts what you are dry on at a boss, and your luck. |
| `/comp` | Shows the running clan comp and where you place in it. |
| `/leaderboard` | Posts the clan leaderboards. |
| `/activity` | Pulls up your activity card: messages, voice time, clan chat. |
| `/help` | Lists the bot's commands. |
| `/note` | Adds, lists, or removes a staff note on a member. |

A full index of the codebase, feature by feature, lives in [FEATURES.md](FEATURES.md).

## Tech

Node.js and discord.js, with a SQLite store. Player data comes from the [Wise Old Man](https://wiseoldman.net) API. Cards are rendered by a small Python service in `services/card-service/`.

## Development

```sh
npm install
npm start
```

The test suite runs with `bash tools/run-suites.sh all`.

## The clan

Oath Forsaken is an iron-first clan that takes mains as full members, from a first boss to endgame raids. Applications run through the website: [oathforsaken.cc](https://oathforsaken.cc).
