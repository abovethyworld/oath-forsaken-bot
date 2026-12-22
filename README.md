# Oath Forsaken Bot

Discord bot for Oath Forsaken, an Old School RuneScape clan.

**The map of everything this bot does is [FEATURES.md](FEATURES.md)** -
the trunk, every feature branch, what each one connects to, and what
sits in the box. If a feature is not listed there, it does not exist.

It handles the server's routine work: application panels and review,
tenure ranks, competition tracking, bounties, staff conversations,
and the profile and collection cards members use in chat. Member
profiles also show on the clan website, oathforsaken.cc.

![Collection log card posted by the bot](docs/collection-log-card.png)

## What it does

- **Applications:** members apply through a panel; staff approval sets their standing, roles, and starting rank
- **Ranks:** tenure roles from Initiate to Godslayer, assigned daily from time in the clan, plus a hand-picked top rank
- **Competitions:** Skill, Boss, and Raid of the Week, tracked on Wise Old Man, with winner roles and in-game titles
- **Cards:** profile, collection log, boss, gains, and dry-streak cards, posted on request
- **Staff work:** one conversation engine for Contact Staff and modmail, a checklist for in-game rank changes, and drift checks against Wise Old Man
- **Bounties:** a rotating bounty board that members claim from

## Commands

14 slash commands cover the cards, the character maker, the live
comp, the guide, and staff notes. Type `/` in the server to browse
them.

Built with Node.js and discord.js.

## Join us

Applications run through the clan website: [oathforsaken.cc](https://oathforsaken.cc)

## About this repo

This repo is public so members can see how the bot works. It is written for Oath Forsaken's server and is not set up to run as-is elsewhere.

Scrapped pieces are kept, inactive, on the `archive/scrapped-2026-12`
branch. Nothing is deleted.
