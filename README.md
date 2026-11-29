<img src="assets/icon.svg" width="64" height="64" alt="">

# SQS Catalog

A members-only directory for a Discord server, built from its introductions channel: every member's
intro in full, searchable by subject, with their links and any contact details they chose to share.

- **Members only.** Visitors sign in with Discord, and the site asks Discord whether they have joined the
  server and, if you set one, whether they hold a particular role. Nothing is served until that passes.
- **Starts with you.** A signed-in member sees their own entry first, can add links and contact
  details to it (an entry shows at most six links, and the ones from the introduction stay), can hide
  their own age or location, and then sees the people they are most likely to want to meet, then everyone else. The ranking comes from the [Jev API](https://docs.typesafe.ai),
  is worked out when the directory is updated, and each person only ever gets their own. They can save
  a "Top 5 peers" picture of the first five, drawn in their browser.
- **The data is not in this repository.** The directory is one JSON document in Cloudflare Workers KV,
  and the links and contact details members add to their own entries are in a small D1 database.
  This repo holds only the code and a set of fictional demo entries.
- **Small.** One Worker (`worker.js`), two HTML pages, no framework and no build step. Runs on
  Cloudflare's free plan.

## How it fits together

| Path | What it is |
| --- | --- |
| `worker.js` | Discord sign-in, the membership check, and the gate in front of everything else. |
| `public-view.js` | Decides what may leave the server: a page of summaries, or one person's details. |
| `public/index.html` | The directory page. |
| `public/login.html` | The sign-in page. |
| `public/privacy.html` | The privacy policy, served at `/privacy` without signing in. |
| `public/embed.png` | The picture shown when the site's link is pasted somewhere (1200×630). |
| `public/demo.json` | Fictional entries, shown until real data is synced. Also documents the data shape. |
| `scripts/data.mjs` | Pulls the directory out of KV and pushes it back (with checks and a backup). |
| `scripts/mesh.mjs` | Scores every pair of people with the Jev API and writes each person's ranking. |
| `scripts/forget.mjs` | Removes one person from the live record, every backup and the local copies. |
| `test/worker.test.mjs` | Tests for the gate. |

Sign-in asks Discord for a single permission (`guilds.members.read`), uses it once to check membership of
the server in `DISCORD_GUILD_ID` (and the role in `DISCORD_ROLE_ID`, when set), then discards the Discord
token. The visitor gets a signed cookie that lasts 24 hours, after which the check runs again, so someone
who leaves or loses the role keeps access for at most a day. The cookie also carries their Discord id,
which is how the server knows which entry is theirs, plus a random session id so signing out can revoke
that exact cookie. A stable Discord id decides whose entry is whose even after a rename; entries filed
without one stay read-only until they are linked to it.

## Against scraping

- Nothing is reachable without signing in, `robots.txt` disallows every crawler (only Discord's
  link-preview fetcher is let in, and it sees the sign-in page like anyone else), and every response
  is marked `noindex`.
- Data is only handed to the catalog page's own request. Opening a data address directly, calling it
  from another site, or fetching it with a plain script gets a 403.
- The list arrives 20 summaries at a time, searched and ordered on the server. A full intro and any
  contact details are fetched one person at a time, when a reader asks for them.
- Cloudflare applies approximate allowances of 90 list requests and 30 detail or edit requests a
  minute, separately at each location handling traffic. Going over either returns a 429 and logs the
  Discord account, which is the only visitor activity the Worker logs. Cloudflare's own per-request
  logs are switched off.
- What someone searches for, and whose entry they open, travels in a request header, never in an address.
- What is sent is trimmed to what the page shows: no dates, opt-out list or sync bookkeeping, nobody
  who opted out, nobody else's ranking, and no age or location that its owner has hidden. A Discord id goes out only as the address of that
  person's Discord profile, behind the "Add friend on Discord" link on their entry.

This raises the effort and leaves a trail. It cannot stop a signed-in member from copying what they
are allowed to read.

## Privacy

`public/privacy.html` describes what this code does with members' data. It is linked from the sign-in
page and the catalog, and it names an address for deletion requests. If you change how data is
collected, shown, matched, backed up or removed, change that page in the same commit. If you run your
own copy, rewrite it for your server.

A deletion request is one command:

```sh
npm run data:forget -- <Discord id>
```

It removes the person from the live record and from everyone's ranking, rewrites every backup in KV
without them, deletes what they added themselves from D1, cleans the local working copy, Wrangler's
local emulator snapshots and saved Jev scores, and leaves their id on a do-not-list list so a later
update cannot add them back. The command exits unsuccessfully and identifies the store if any removal
cannot be verified. It cannot
reach their Discord messages, anything TypeSafe AI kept from scoring requests, or D1's own recoverable
history (7 days on the free plan, 30 on paid).

## Setup

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account and Node 20+.

1. **Create a Discord application** at <https://discord.com/developers/applications>. Under **OAuth2**,
   copy the Client ID, reset and copy the Client Secret, and add two redirects:
   `http://localhost:8787/auth/callback` and `https://<your-site>/auth/callback`, then press
   **Save Changes**. No bot is needed.

   Discord matches these character for character. If sign-in ends on "Invalid OAuth2 redirect_uri",
   the address people are visiting is not in that list: check for `http` vs `https`, a trailing slash,
   or a different domain (a `workers.dev` address and a custom domain each need their own entry). The
   Worker logs the exact address it sent each time someone starts signing in.
2. **Install and sign in to Cloudflare.**
   ```sh
   npm install
   npx wrangler login
   ```
3. **Create the private data stores** and paste the ids they print into `wrangler.jsonc`.
   ```sh
   npx wrangler kv namespace create DIRECTORY     # the directory itself
   npx wrangler d1 create sqs-catalog             # what members add to their own entries
   ```
   The table inside the database is made on first use. Without the database the site still works;
   members just are not offered a way to add to their entries.
4. **Set the server and the address.** In `wrangler.jsonc`, put your Discord server id in
   `DISCORD_GUILD_ID`, optionally a required role id in `DISCORD_ROLE_ID` (delete the line to let in
   every member), and your own domain in `routes`. The domain has to be on your Cloudflare account
   (its nameservers pointing at Cloudflare). To use the free `workers.dev` address instead, delete
   `routes` and `dev.host` and set `workers_dev` to `true`.
5. **Add the secrets and deploy.**
   ```sh
   npx wrangler secret put DISCORD_CLIENT_ID
   npx wrangler secret put DISCORD_CLIENT_SECRET
   npx wrangler secret put SESSION_SECRET      # any random string, 32+ characters: openssl rand -hex 32
   npm run deploy
   ```

To run it locally, copy `.dev.vars.example` to `.dev.vars`, fill it in, and run `npm run dev`
(<http://localhost:8787>).

## Save an introduction from Discord

Enable User Install with the `applications.commands` scope on the existing Discord application.
Set `DISCORD_PUBLIC_KEY` (General Information) and `CATALOG_IMPORTER_ID` (the operator’s Discord user ID)
as Worker secrets. Deploy the Worker, then set the application’s Interactions Endpoint URL to
`https://<your-site>/discord/interactions`. Discord checks the signed endpoint when you save it.
Register the command with `node --env-file=.dev.vars scripts/register-command.mjs`. Open the printed
account-install link. In the configured introductions channel, open a message’s Apps menu and select
**Save to catalog**. An ephemeral reply confirms whether the message was saved. Only the configured
operator can save. Selected texts are searchable in the catalog and grouped by author. Bulk imports
control curated fields, subject tags and peer rankings.

## Profile updates

Members can choose **Add update** on their own entry. The date index sits above the introduction.
Expanding the entry shows its numbered updates in posting order. Updates live in D1 and survive
bulk imports. Their dates use Pacific time. The deletion command removes both selected messages and
profile updates.

## Updating the directory

```sh
npm run data:pull     # KV -> private/directory.json
# edit private/directory.json
npm run data:mesh     # optional: rank who meshes with whom (needs TYPESAFE_API_KEY in .env)
npm run data:push     # checks the file, backs up the previous version in KV, uploads
```

**Labelling ages and locations.** A member can hide their own age or location. For that to reach
the text of their intro too, each entry carries `cuts`: the exact words of the intro that state the
age or the place, and what goes in their place (usually nothing).

```json
"intro": "Hey, I'm Maya, 17, from Toronto. I build things.",
"cuts": {
  "age": [[", 17", ""]],
  "location": [[", from Toronto", ""]],
  "both": [[", 17, from Toronto", ""]]
}
```

`both` is only needed where the two pieces overlap or would not read right when both are gone.
`data:push` refuses a real entry that has an age or a location but no `cuts` for it, and checks that
every labelled piece is in the intro exactly once. The intro itself is stored whole; the cuts are
applied when the site shows it. If the database holding members' choices cannot be read, the site
leaves out every age and location rather than show one that someone hid.

`data:mesh` asks Jev six things about each pair of people: how specific the overlap in their interests
is, whether each is someone the other says they want to meet (asked in both directions), whether each
could help with what the other is doing (both directions), and whether they share a pastime. A
person's ranking weights what they asked for and the specific overlap most. It
sends the pair's subject tags and intro text to TypeSafe AI and nothing else. Each pair is scored
once, so a first run on N people makes N×(N−1)/2 requests and later runs only cover new or edited
entries. Without it the site works the same, just without the "For you" order.

`private/` is git-ignored. The live site picks up a push on the next page load. An entry can carry an
optional `"badge"`, a short label such as `"Academy Staff"` that is shown next to the name and can be
searched for. It is not a subject and is never sent for matching. Add `-- --local` to either
command to work against the local store that `npm run dev` reads.

## Tests

After cloning, run `git config --local core.hooksPath .githooks` to enable the pre-commit check.
It checks staged files for local configuration, profile exports in `public/`, and changes to the
fictional demo records. Rankings can change among the existing demo profiles. If you already use
custom hooks, call `node scripts/check-publication.mjs` from your existing pre-commit hook.

```sh
npm test
```
