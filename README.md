# vis-stream

[gource](https://gource.io/) inspired pure-browser visualizer -- feed it a csv
from a git repo (or anything else with a date and a schema) and visualize.

Three types of visualizations: bloom, fixed-mesh, and growing-boxes.

**Try it: <https://msporleder.github.io/vis-stream/>** ([demo data](https://msporleder.github.io/vis-stream/?demo))

## Use

Open the link above, or `index.html` from a checkout. No install, no build, no server.

    ./git2csv.sh /path/to/repo > repo.csv

Drop the file on the page, use the `file` / `dir` buttons, or paste lines.

## Schema

One event per line; `|`, tab or `,` delimited. Column roles in order:

    time|actor|action|path

- `time`: unix seconds, unix millis, or anything `Date.parse` reads
- `action`: `A` / `M` / `D` are add / modify / delete; anything else is just a colour
- other column names are ignored; a header row with a `path` column is used as the schema

## Controls

| | |
|---|---|
| space | pause / start |
| `[` `]` | halve / double speed |
| right arrow, `⏩` | skip ahead 30s of playback |
| clock (bottom-left) | set a later date to skip to it |
| click a person | follow them; Esc to stop |
| hover | file path, person, or box name |
| `attic` | park idle files in a corner until touched again |
| depth number | directory levels shown |

URL parameters: `src`, `schema`, `sep`, `layout`, `eps`, `attic`, `depth`, `demo`.
A `src` ending in `/` reads `index.txt` there (one chunk file per line) and keeps polling it.
