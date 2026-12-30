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
   The Java pattern tests run only when `GSON_JAR` points to a Gson jar.
3. Before you add a kill switch or a pattern, check its name against a copy of the mod:
   `node tools/validate.mjs --mod ../SkyblockUltimate`. It shows how many features or patterns each entry
   hits and warns about names it does not know.
4. Merge to `main`. The publish workflow signs and releases it. A merge that touches `datasets/` or
   `schemas/` reaches players within about 10 minutes.

## Data sets

| Folder | Use it to |
| --- | --- |
| `datasets/islands/v1` | Name islands, map Mod API mode strings to them, list sidebar areas. Set `confirmed: true` only after seeing it in a `/sbu record` recording |
| `datasets/patterns/v1` | Fix a text pattern after Hypixel changes a message: `key` of the pattern in the mod, new `regex`, its named `groups` (must be the same as before), real `examples` of the new text |
| `datasets/killswitch/v1` | Switch off a feature or pattern quickly (rule change, crash, wrong output). `target` is an id or a prefix such as `dungeons.*`; limit it with `modVersions` |
| `datasets/notices/v1` | Tell players something short, for example "update to 0.3.1". Plain text, no links |

`modVersions` takes a suffix: `"until": "0.1.0-alpha.7"` reaches every mod below alpha 7. Mods up to `0.1.0-alpha.21` ignore
suffixes and take themselves for `0.1.0`, so that entry misses them; how to reach those is in the mod's `docs/data-repo.md`.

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

`.github/workflows/prices.yml` asks for a run every 15 minutes (GitHub starts far fewer). A run replaces four files
on the release `prices` (never marked latest). The mod reads them from `releases/download/prices/<name>`.

| File | What it holds |
| --- | --- |
| `lowest_bin.json` | Lowest Buy It Now price per item, and when Hypixel made the list it comes from (`updated`) |
| `clean_bin.json` | The same for copies without upgrades, with how many are listed: the base of the mod's estimated value |
| `averages.json` | The usual lowest price over 1 day and 3 days (medians) |
| `history.json` | One value per item and hour for 72 hours. The averages are made from it, and it cannot be collected again |

A copy counts as clean when it has no paid upgrade. Requirements, origin notes, Blacksmith reforges, enchanting table levels
and a level 1 farming tool do not count as upgrades. The log of each run ends with the attributes that most often are the
only thing keeping a copy from counting: look there for what the list in `tools/lowest-bin.mjs` still misses.

A stack counts per piece, in both lists, and as one listing.

Price keys are explained in `tools/lowest-bin.mjs`. Pets also get `+100` and `+200` keys: the cheapest one at that level or above.
New Year Cakes also get a key per year (`NEW_YEAR_CAKE;441`) and pets with a skin one per skin (`LION;4@LION_WHITE`). These
come beside the ordinary key, as do `REAPER_ORB+RECOMB`, `HYPERION+5STAR`, `+10STAR` and `+5STAR+RECOMB` (the cheapest copy with
at least that much on it: most recombobulated items cost far more than plain ones). They never replace the
ordinary key, because older versions of the mod know only that one.

The steps of a run:

1. `tools/prices-release.mjs download` gets the published files. If GitHub does not answer, the run stops: only a file
   that really does not exist counts as "none yet".
2. `tools/lowest-bin.mjs` reads every page of Hypixel's public auction list (no API key). Hypixel rebuilds the list about
   once a minute, so pages from an older list are read again until all fit together (`tools/auctions.mjs`). Each auction
   counts once; sold and expired ones do not count. Then `tools/price-guard.mjs` compares the result with the published files.
3. `tools/bin-history.mjs` adds the prices to the history and works out the averages.
4. `tools/prices-release.mjs publish` uploads all files under other names, checks them, and only then lets them change
   places with the old ones. If a run is cut off here, the next run finishes or undoes it.

To try it by hand: `npm run lowest-bin` writes `dist/lowest_bin.json` and `dist/clean_bin.json` and publishes nothing.

### When a prices run fails

The published prices stay as they were, and the mod shows their age. The page of the run says what was wrong:

- **Hypixel or GitHub did not answer:** nothing to do, the next run tries again.
- **"Not publishing, the old prices stay":** the result is very different from the published prices. Look at the numbers in
  the message. If the change is real, start the workflow by hand and tick `accept_changes`. Otherwise it passes on its own
  once the published prices are 12 hours old, unless the result is absurd (`ABSURD` in `tools/price-guard.mjs`).
- **"could not be read" for most auctions:** Hypixel changed its item format. Fix `tools/nbt.mjs`. This never passes on its own.
- **"The published history.json is damaged":** new prices still go out, but no averages. Repair the file, or delete it from
  the release to start a new history (averages come back after about a day).

GitHub switches off the schedule of a public repository
[after 60 days without activity in it](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
Prices then stop without a failed run. Turn it on again under Actions, "prices", "Enable workflow". A daily check in the mod's
repository (`.github/workflows/prices-watch.yml` there) opens an issue when the published prices are more than a day old.

## Changing a schema

Adding an optional field: edit the schema in place. Anything else (renaming, removing, changing
meaning): create `v<N+1>` beside `v<N>` and keep both until no supported mod release reads only
the old one.

## Releases

Each push to `main` creates release `data-<sequence>` with `index.json`, `index.json.sig` and
`bundle.json.gz`. Requires the secret `SBU_DATA_SIGNING_KEY` (create with `node tools/keygen.mjs`);
without it nothing is published.

New signing key: add it to `MOD_PUBLIC_KEYS` in `tools/lib.mjs` only after a mod release trusts it. To test locally with
another key, use `node tools/build.mjs --any-key`.
