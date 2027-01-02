# Pull requests in Pi Roam

The **Pull requests** app is where you check, correct and merge the open pull requests of the repositories you work in. It installs with nibble. Its data comes from [vert](https://github.com/adlrocha/vert), which nibble's installer also installs, and vert reads GitHub with your `gh` sign-in. Only the owner of the Pi can open it.

## The list

Pull requests of every repository are grouped by what they need:

| Group | What is in it |
| --- | --- |
| New commits since your comments | You sent comments, a push came after them, and its checks ended |
| Ready for you | Nothing on GitHub holds it back |
| With the agent | You sent comments, and no push whose checks ended has come since |
| Not ready yet | Drafts, conflicts, requested changes, and checks that fail or still run. Also, right after a push, while GitHub is checking for conflicts |
| Opened by bots | Dependency updates and the like, folded |

- The number on Home counts the first two groups, without the folded ones.
- **Explain all** has an agent read the pull requests of a group that nobody explained yet, two at a time. Each then says how many points it leaves to settle.
- Pull requests nobody touched for 30 days are folded, unless you sent comments on them.
- It covers the GitHub repositories you had a session in during the last 7, 30 or 90 days, with any agent. A session in a worktree counts for its repository. They are listed at the end of the page, with the error of any that can't be read.
- A session started in a folder above your repositories, such as `~/workspace`, belongs to none of them. Use **Add repository** to keep one in the list.

## What needs you

A pull request opens with the points to settle before it merges. Each says where it comes from:

- **From GitHub**: conflicts and failing checks.
- **Found by vert**: changed code the explanation doesn't account for.
- **The agent's opinion**: broken or strained rules of the repository, concerns, and behavior it found no test for.

The last two need an explanation. **Explain** has an agent read the change with `vert pr --explain`. It uses your model, so it only runs when you press it. It can take a few minutes, and you can leave the page meanwhile.

Settle a point in one of these ways:

- **Ask for a fix** writes a comment you can change and keeps it as a draft. The agent gets it when you press **Send**. Removing the draft before that opens the point again, and so does a later commit that still has it.
- **Fine** puts the point away. It comes back if a later explanation words it differently.
- **Don't count this check** leaves a check out in the whole repository, for one that fails for reasons of its own. You can count it again under the settled points.

**What changed** follows, with a diagram if the agent drew one, what behaves differently, and the order to read the code in. The tests it names are the ones the agent says check a behavior. Nothing confirms that they do.

## Reviewing the code

- Press a line number to comment on that line, and hold Shift to take the lines up to another one, at most 50 within one block of the diff. Past that, only the line you pressed last is taken. Comments are saved as drafts.
- **Comment on the whole pull request** keeps a draft that isn't about any line. It goes with the others when you send them.
- After a push, a comment stays beside its lines if their text is still there. Otherwise it shows above the file with the lines it was about.
- **Viewed** closes a file. A push opens it again only if it changed that file's diff. Every push opens a binary file again, because vert can't tell whether it changed.

## Sending comments

**Send** puts every draft in one message to the pull request's review chat. The first send starts that chat, in the folder where the branch is checked out or else in the repository's main folder, and later sends go to the same one. If you archive or delete the chat, the next send starts another.

The agent is told to work on the pull request's branch, to answer questions in the chat, and not to post your comments on GitHub. It follows the repository's own rules, so it may commit and push its changes to the branch.

## Merging

**Merge** first says what is still open: failing checks, points to settle, comments you didn't send. Pressing **Merge now** or **Merge anyway** merges on GitHub as you.

- It runs `gh pr merge` with the repository's default method. It doesn't delete the branch or use administrator rights.
- It merges only the commit the page shows. If somebody pushed since, GitHub refuses and nothing merges. Refresh to see the new commits.
- GitHub's own rules for the branch still apply. With a merge queue, GitHub merges later and the page says so. While a required check still runs or fails, GitHub refuses.
- In a repository that deploys from its main branch, a merge deploys.

Merging is the only thing the app writes to GitHub. `nibble land` doesn't take part, since it is for merging without you.

## When something is missing

| It says | Do |
| --- | --- |
| vert isn't installed, or can't print pull requests | Run nibble's installer again |
| A GitHub error under a repository | Check `gh auth status`; the other repositories still show |
| gh's own words under **Merge** | GitHub refused the merge. Follow what it says, then refresh |
| No session worked in the repository | Add it by its folder |

### A store it can't open

If the app says that `nibble.pulls.reviews` is "recorded with another definition" with the latest nibble, it was first installed from a commit of 2 January 2027 that stored its data wrongly. Only installs that had no earlier version of the app can be in this state. Take out the two tables. That forgets every comment, viewed mark, explanation and link to a review chat kept in the app; the chats themselves stay. Points you had asked to fix stay under the settled ones until you open them again.

You need `sqlite3`. Use the `data` folder that `pi-roam paths` prints, here the one on Linux. On macOS it is under `~/Library/Application Support/Pi/pis`.

```sh
pi-roam stop
DATA=~/.local/share/pi/pis/default
sqlite3 "$DATA/server/store.sqlite" <<'SQL'
DROP TABLE "nibble.pulls.store:nibble.pulls.reviews";
DROP TABLE "nibble.pulls.store:nibble.pulls.explanations";
DELETE FROM chord_tables WHERE name IN ('nibble.pulls.store:nibble.pulls.reviews', 'nibble.pulls.store:nibble.pulls.explanations');
SQL
pi-roam start
```

`VERT_BIN`, `NIBBLE_BIN` and `GH_BIN` name other binaries for the plugin to run.
