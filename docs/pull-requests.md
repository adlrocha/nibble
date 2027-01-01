# Pull requests in Pi Roam

The **Pull requests** app shows the open pull requests of the repositories you work in, and lets you review one line by line. It installs with nibble. Its data comes from [vert](https://github.com/adlrocha/vert), which nibble's installer also installs, and vert reads GitHub with your `gh` sign-in. Only the owner of the Pi can open it.

## The list

- It shows the GitHub repositories you had a session in during the last 7, 30 or 90 days, with any agent. A session in a worktree counts for its repository.
- A session started in a folder above your repositories, such as `~/workspace`, belongs to none of them. Use **Add repository** to keep one in the list.
- Pull requests nobody touched for 30 days are folded. The number on Home leaves them out.

## Reviewing one

- Press a line number to comment on that line, and hold Shift to take the lines up to another one, at most 50 within one block of the diff. Past that, only the line you pressed last is taken. Comments are saved as drafts.
- After a push, a comment stays beside its lines if their text is still there. Otherwise it shows above the file with the lines it was about.
- **Viewed** closes a file. A push opens it again only if it changed that file's diff. Every push opens a binary file again, because vert can't tell whether it changed.
- **Explain** has an agent read the change with `vert pr --explain`. It uses your model, so it only runs when you press it. It takes a few minutes, and you can leave the page meanwhile.

## Sending comments

**Send** puts every draft in one message to the pull request's review chat. The first send starts that chat, in the folder where the branch is checked out or else in the repository's main folder, and later sends go to the same one. If you archive or delete the chat, the next send starts another.

The agent is told to work on the pull request's branch, to answer questions in the chat, and not to post your comments on GitHub. It follows the repository's own rules, so it may commit and push its changes to the branch. The app itself writes nothing to GitHub.

## When something is missing

| It says | Do |
| --- | --- |
| vert isn't installed, or can't print pull requests | Run nibble's installer again |
| A GitHub error under a repository | Check `gh auth status`; the other repositories still show |
| No session worked in the repository | Add it by its folder |

`VERT_BIN` and `NIBBLE_BIN` name other binaries for the plugin to run.
