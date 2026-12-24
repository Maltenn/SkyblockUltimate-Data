# SkyblockUltimate-Data

Live game data for the Skyblock Ultimate mod: text pattern fixes, island info, the kill switch
and notices. The mod downloads it, checks its signature and uses it without a new mod release.

**Data only.** Nothing here can run code, switch a feature on, change a player's settings or
make the game do anything on the server. The full design is `docs/data-repo.md` in the mod's
repository.

## Editing data

1. Branch, edit a file under `datasets/<name>/v<N>/`, open a pull request.
2. CI checks it: `npm ci && npm run validate && npm test`, and pattern overrides with
   `java -cp gson.jar tools/CheckPatterns.java`. Editors that read `$schema` (VS Code) show
   mistakes while you type.
3. Merge to `main`. The publish workflow signs and releases it; players get it within about
   10 minutes.

## Data sets

| Folder | Use it to |
| --- | --- |
| `datasets/islands/v1` | Name islands, map Mod API mode strings to them, list sidebar areas. Set `confirmed: true` only after seeing it in a `/sbu record` recording |
| `datasets/patterns/v1` | Fix a text pattern after Hypixel changes a message: `key` of the pattern in the mod, new `regex`, its named `groups` (must be the same as before), real `examples` of the new text |
| `datasets/killswitch/v1` | Switch off a feature or pattern quickly (rule change, crash, wrong output). `target` is an id or a prefix such as `dungeons.*`; limit it with `modVersions` |
| `datasets/notices/v1` | Tell players something short, for example "update to 0.3.1". Plain text, no links |

Example kill switch entry:

```json
{
  "id": "ks_2027_01_05_visitor_timer",
  "kind": "feature",
  "target": "garden.visitor_timer",
  "modVersions": { "until": "0.3.1" },
  "reason": "Shows wrong times since the Garden update. Fixed in 0.3.1.",
  "issued": "2027-01-05"
}
```

Example pattern override:

```json
{
  "key": "chat.garden.visitor_arrived",
  "regex": "(?<name>.+) has arrived on your Garden!",
  "groups": ["name"],
  "examples": ["Jacob has arrived on your Garden!"],
  "reason": "Hypixel reworded the message on 2027-01-05"
}
```

## Prices

`.github/workflows/prices.yml` asks for a run every 15 minutes (GitHub starts far fewer): `tools/lowest-bin.mjs` reads every page of
Hypixel's public auction list (no API key), keeps the lowest Buy It Now price per item and uploads
`lowest_bin.json` to the release `prices` (never marked latest). The mod's price tooltips read it
from `releases/download/prices/lowest_bin.json`. Price keys are explained in the script (pets also get `+100` and
`+200` keys: the cheapest one at that level or above). Run it by
hand with `npm run lowest-bin` (writes `dist/lowest_bin.json`). The same run writes `clean_bin.json`:
the lowest price and the number of listings of copies without upgrades, the base of the mod's
estimated value.

## Changing a schema

Adding an optional field: edit the schema in place. Anything else (renaming, removing, changing
meaning): create `v<N+1>` beside `v<N>` and keep both until no supported mod release reads only
the old one.

## Releases

Each push to `main` creates release `data-<sequence>` with `index.json`, `index.json.sig` and
`bundle.json.gz`. Requires the secret `SBU_DATA_SIGNING_KEY` (create with `node tools/keygen.mjs`);
without it nothing is published.
