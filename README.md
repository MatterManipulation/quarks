# Quarks

Matter's own marketplace. It holds no quark: `marketplace.json` pins Matter's quarks, each in a repository of its own, to one reviewed commit, and Matter shows them in the list's order.

- [quark-slides](https://github.com/MatterManipulation/quark-slides.git): Slides. Decks you and your agents make, in PowerPoint’s format.
- [quark-draw](https://github.com/MatterManipulation/quark-draw.git): Draw. Boards you and your agents draw on, with live items from your other quarks.
- [quark-pdf](https://github.com/MatterManipulation/quark-pdf.git): PDF. Comment on PDFs and have an agent make the next version.
- [quark-code](https://github.com/MatterManipulation/quark-code.git): Code. Give a coding task its own thread and review changes beside the conversation. Code keeps your repositories cloned and current for agents to read in place.
- [quark-terminal](https://github.com/MatterManipulation/quark-terminal.git): Terminal. Terminals where agents suggest commands, and you run, edit or deny each one.
- [quark-browser](https://github.com/MatterManipulation/quark-browser.git): Browser. Open a page with your agent and point to the part you mean.
- [quark-projects](https://github.com/MatterManipulation/quark-projects.git): Projects. Keep work in a project with its folder, instructions, main agent and chats.
- [quark-jira](https://github.com/MatterManipulation/quark-jira.git): Jira. Your Jira issues as an inbox: what needs you first, what you work on next, and each issue to read, answer and move on.
- [quark-devices](https://github.com/MatterManipulation/quark-devices.git): Devices. Android phones, Android emulators and iOS simulators that you and your agents use together.
- [quark-deep-time](https://github.com/MatterManipulation/quark-deep-time.git): Deep time. Nine animated backgrounds where ages pass in a day, and three themes.
- [quark-elsewhere](https://github.com/MatterManipulation/quark-elsewhere.git): Elsewhere. Seven animated backgrounds, each a place to look out from through the day.

## Pins

Each entry of `marketplace.json` pins a quark's repository to the commit people get:

```json
{
  "url": "https://github.com/MatterManipulation/quark-draw.git",
  "commit": "16e53c13187b6897ef277a23b1851cf977e7a62e",
  "tree": "e3dd9252eac04b98426acade009f4e1070db789f",
  "kit": "2026.11.21.22"
}
```

`tree` is Git's ID of that commit's files, and `kit` the kit its `quark.json` names. A merge to a quark's `main` reaches nobody until its pin moves here. The official list pins every entry, `kit` included, at the repository's root: a plain URL is refused.

### Moving a pin

1. In the quark's repository, merge the version to release, and let its checks pass.
2. Print its pin: `node scripts/pin.ts https://github.com/MatterManipulation/quark-draw.git main`. It names the commit `main` is at, its tree and its kit.
3. Put that pin in place of the entry's, and open a pull request here.

### Reviewing a pin

- Read the quark's changes between the old commit and the new one on GitHub: the code people will run is exactly that commit.
- The new `kit` must be one a released Matter has. A Matter older than the kit shows "Update needs a newer Matter" and keeps the version it has.
- The Check workflow (`.github/workflows/check.yml`) runs on the pull request with no secret: `npm test`, then `npm run check-pins`, which checks every pin as the publish will. The commit must be on the quark's default branch (a commit served by its ID alone may be one no one merged), its tree the pin's, its `quark.json` naming the pin's `kit`, and its files ones Matter installs.
- Name a quark's repository as Matter does, `https://github.com/MatterManipulation/<name>.git`: Matter refuses every other spelling of it.

### Publishing

The Publish workflow (`.github/workflows/publish.yml`), once turned on, runs on each merge to `main`, or by hand, with `node scripts/publish-marketplace.ts` and the variables it names. It publishes only `main`'s tip, and checks every pin as the Check workflow does. It packs each pinned commit into `/marketplace/archives/<repository>/<commit>.tar.gz` on Matter's site, created once and never replaced: an archive already there is checked by the tree it unpacks to and listed as it is. Once every archive is reachable at the size and sha256 it will list, it writes `/marketplace/v1/listing.json`, signed with `marketplace-1`, the key Matter checks, and stamped `issued` with the time it was signed. A Matter refuses a listing issued before the newest it read, so the publish refuses to write one that isn't newer than the one published, and writes nothing when it can't read the one published: only the site's "not found" means there is none yet. It checks `main` is still at the list's commit just before it signs. An archive already published is judged by the rules Matter installs by before its tree is compared. A repository whose Git objects are named in SHA-256 is refused for now. A refusal at any step leaves the listing people read as it was.

