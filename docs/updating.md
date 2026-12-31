# Updating and removing

```sh
flesh update --check          # only looks
flesh update                  # installs the latest release
flesh update --version 0.3.4  # installs one specific release
```

Let your agents finish first: an update restarts FLESH. Afterwards close and reopen the desktop window. Open browser pages reload by themselves once nothing is half typed.

Machines that you paired with **Full access** can be updated from **Settings → Environments**.

## From 0.3.0, 0.3.1 or 0.3.2

Let your agents finish and close every FLESH window. Run `flesh update` once and wait until it has finished before you open FLESH again.

Look through your schedules and waiting messages afterwards. Up to 0.3.2, FLESH did not save who had created them, so lowering another machine's access leaves those in place: they could be your own.

## From 0.1.1

Existing links between machines stay. Directions that did not exist yet are added as **Read-only**. To allow more, change it under **Environments & Fleet** on the machine that is being accessed.

## Where things are

| | macOS and Linux | Windows |
|---|---|---|
| Program | `~/.flesh`, on a Mac also `/Applications/FLESH.app` | `%USERPROFILE%\.flesh` |
| Working copies made by agents | `~/.flesh/projects` | `%USERPROFILE%\.flesh\projects` |
| Chats, settings and keys | `~/.config/flesh` | `%USERPROFILE%\.config\flesh` |
| Attachments | `~/.cache/flesh/attachments` | `%USERPROFILE%\.cache\flesh\attachments` |

Your own projects stay where they are.

## Removing FLESH

```sh
flesh uninstall           # keeps ~/.flesh/projects and ~/.config/flesh
flesh uninstall --purge   # also deletes projects in ~/.flesh/projects, settings and keys
```

Add `--dry-run` to any `flesh` command to see what it would do. Nothing is changed then.

> [!CAUTION]
> `--purge` also deletes the working copies that agents made under `~/.flesh/projects`. Commit or copy what you want to keep.
