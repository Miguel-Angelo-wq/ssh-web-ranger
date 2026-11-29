# ssh-web-ranger

A ranger-like, **read-only** file explorer in the browser, reached through an SSH tunnel.

## Use

On the server (leaves it running in the background; safe to repeat):

    bin/web-ranger start        # prints the link, including your token

On your computer, forward the port each time you connect:

    ssh -L 8390:localhost:8390 user@server

or permanently in `~/.ssh/config` there:

    Host myserver
        HostName <address>
        User user
        LocalForward 8390 localhost:8390

Open the printed `http://localhost:8390/?token=...` once; a cookie keeps you logged in, so
afterwards `http://localhost:8390/` is enough. If 8390 is taken on your computer, use
`ssh -L 9000:localhost:8390` and open port 9000.

Start at login: a systemd user service, `~/.config/systemd/user/web-ranger.service`, enabled with
`systemctl --user enable web-ranger`. It runs from your first login until your last session ends.
While it is installed, `start`/`stop`/`restart`/`status` on port 8390 control the service.
Logs: `journalctl --user -u web-ranger`. Undo: `systemctl --user disable --now web-ranger`
and delete that file.

Optional: `ln -s "$PWD/bin/web-ranger" ~/.local/bin/`.

Commands: `start [-q] | stop | restart | status | url | run` (foreground).
Press `?` in the page for the keys. `v` is the thumbnail grid.

## Settings (environment variables)

| Variable | Default |
|---|---|
| `WEB_RANGER_PORT` | 8390 |
| `WEB_RANGER_START` | home directory |
| `WEB_RANGER_CACHE` | `.cache/thumbs` in this folder |
| `WEB_RANGER_CACHE_MB` | 2048 (least recently used thumbnails are removed) |
| `WEB_RANGER_CONFIG` | `~/.config/ssh-web-ranger` (token, pid, log) |

## Security

Listens on 127.0.0.1 (localhost) only. Since other accounts on the server can also reach loopback ports,
every request needs the token (stored with mode 600). Anyone with the link can read whatever
your user can. To revoke it, delete the token file and run `web-ranger restart`.
There are no write, rename or delete operations.

## Development

Node >= 20 and `npm install`. Optional tools: ffmpeg (video/BMP thumbnails), pdftoppm (PDF),
ImageMagick (HEIC). Tests: `npm test`.
