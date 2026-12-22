# Getting a module listed

You wrote a listen-fire module, say `@acme/weather`, and published it. Anyone can already add it by its address, but few people know an address. Once the module is in this registry, people add it by typing its name.

You list it with a pull request that adds one file. A check runs `listen-fire add` on each version you add, and reviewers read your source. Each later release is a pull request that adds one line.

## 1. Publish the module

Publish it to a container registry, as [Writing a module](https://github.com/listen-fire/listen-fire/blob/main/docs/writing-a-module.md) shows:

```
$ listen-fire modules publish ./weather --to ghcr.io/acme/weather
…
published @acme/weather 0.1.0 to ghcr.io/acme/weather
checksum sha256:9ae1bb42…
To list this release, add the next line to "versions" in the module's entry in the modules list. It is the checksum of the release, which covers the module's file and its manifest.
"0.1.0": "sha256:5a4cbd87…"
```

listen-fire calls this registry the modules list. Keep the last quoted line. It is the checksum of the release: of the module's file, its name, its hosts and its protocol together.

## 2. Add the module's file

Open a pull request that adds `list/@acme/weather.json`:

```json
{
  "name": "@acme/weather",
  "address": "ghcr.io/acme/weather",
  "hosts": [
    "api.weather.example"
  ],
  "source": "https://github.com/acme/weather",
  "versions": {
    "0.1.0": "sha256:5a4cbd87…"
  }
}
```

- `name` is the module's name. The file's path repeats it.
- `address` is where you published the module: a container registry named by a public domain name, such as `ghcr.io`. The check refuses an IP address, and a name it can tell is not public, such as `localhost` or a name that ends in `.local` or `.internal`.
- `hosts` is the same list as `lf.reaches` in your `package.json`, spelled the same way. listen-fire compares them letter for letter, so `API.weather.example` does not match `api.weather.example`. A host is a plain name in lower case: no `*`, no port. Write a name with letters outside ASCII in its punycode form.
- `source` is an `https://` link to the module's source, for the people who review it.
- `versions` holds the line that publish printed.

Write the file as above: two spaces of indent, the fields in this order, and the newest version first. If yours differs, the check prints the file as it should be.

## A module that fills a role

Some modules fill a role on the host: a rate limiter, a file store, a model provider. People add one with the role in front of its name, `listen-fire add limiter=@acme/postgres`. Its file has the role in front of the scope, and a `role` field:

`list/limiter=@acme/postgres.json`

```json
{
  "name": "@acme/postgres",
  "role": "limiter",
  "address": "ghcr.io/acme/postgres",
  "hosts": [],
  "source": "https://github.com/acme/postgres",
  "versions": {
    "0.1.0": "sha256:5a4cbd87…"
  }
}
```

- `role` is one of `models`, `judge`, `store`, `files`, `limiter`, `browser`, `wake`, `ocr`, `secrets` and `movements`. A module that fills no role leaves it out.
- `name` stays the plain name, `@acme/postgres`. The check refuses a `name` with the role in it.
- The path and the fields say the same thing. The check refuses a file with a `role` at `list/@acme/postgres.json`, and a file with no `role` at `list/limiter=@acme/postgres.json`.
- A name under `@builtin/` is refused. That scope is kept for the parts built into listen-fire.
- The check runs `listen-fire add limiter=@acme/postgres@<version> --yes`, so the program also checks that the module's own manifest says the same name and role.
- A module's role never changes in the list, as its name never does. A module with another role is a new file, reviewed as a new module.

Everything else on this page is the same for a module with a role.

## 3. The check

A check runs on every pull request. It reads only `list/`, so a pull request that changes any other file fails it: keep yours to the module's file, and bring your branch up to date with `main` if it is behind. For each file the pull request touches, the check:

- reads the file: its path, its fields, and how it is written;
- compares it with the same file on `main`: a version already listed must keep its checksum and stay, and the name and the path never change;
- looks through every earlier copy of the file on `main`: a version or a module that a maintainer removed cannot be added again;
- serves the pull request's files on the check's own machine, and for each version you add, runs `listen-fire add @acme/weather@<version> --yes` in a new project.

So the refusals a person would see are the ones that fail it:

- `MODULE_HOST_NOT_LISTED`: the version sends requests to a host the file does not list.
- `MODULE_CHECKSUM_NOT_LISTED`: the release at the address is not the one you listed.

The summary of the check "list checked" starts with one of two sentences:

- `Only new versions, and listen-fire accepted each one.` The pull request adds versions and changes nothing else. A maintainer merges it without reading source when the check is green and the pull request changes one file under `list/`.
- `A maintainer reads every line below.` Anything else: a new module, a new host, a new address, a new source link, or a failure. A maintainer reads each line before a merge.

## 4. The review

A new module, a new host and a new address each need a reviewer. They read your source and the file, and look at four things:

- Your source is public, and it is what `source` links to.
- Each host belongs to the system the module is for.
- The name does not pass itself off as someone else's.
- `listen-fire modules test` passes in your source repository.

A review reads source. Nobody can prove that a published file was built from it. What listen-fire enforces is the checksum and the hosts this registry records.

Once the pull request is merged, anyone can add the module by name.

## Releasing a new version

Publish the new version, then open a pull request that adds the line publish printed at the top of `versions`:

```diff
   "versions": {
+    "0.2.0": "sha256:35dc50f1…",
     "0.1.0": "sha256:5a4cbd87…"
   }
```

The check adds 0.2.0, and the summary of "list checked" starts `Only new versions, and listen-fire accepted each one.` Once the pull request is merged, `listen-fire update` takes the new version in every project that added the module by name. Until then, those projects do not see it.

Never publish a different file under a version that is already listed. listen-fire refuses it, because its checksum no longer matches. Publish a new version instead.

## A module that runs on Node

A module published as an npm package, which runs as a Node process, lists its versions in a `node` block. listen-fire installs one with the person's own npm, and does not limit what it does, so the entry states the facts a person reads before they agree. The check finds each fact itself and refuses an entry that differs.

`list/ocr=@acme/scan.json`

```json
{
  "name": "@acme/scan",
  "role": "ocr",
  "hosts": [
    "api.acme.example"
  ],
  "holdsKey": "It takes a service account's private key as a setting and signs with it itself.",
  "source": "https://github.com/acme/scan",
  "node": {
    "package": "@acme/scan",
    "start": "lf-external.yaml",
    "versions": {
      "0.1.0": {
        "integrity": "sha512-…",
        "engines": ">=24.20.0 <25",
        "packages": 30,
        "installedBytes": 49148575,
        "installScripts": [],
        "source": "https://github.com/acme/scan",
        "revision": "3f2a91c…40 hex digits…"
      }
    }
  }
}
```

- `package` is the npm name, and `start` the install entry inside the package that the host starts: a file name ending `.yaml`, never a path.
- `integrity` is npm's checksum of the version's file. The check hashes the file itself.
- The version must carry `npm-shrinkwrap.json`. Every package in it comes from the npm registry with a `sha512` integrity: no git, no file path, no web address. A dependency named by any other form than a version range is refused, and so is a package that carries its own `node_modules` and an entry that carries `hasShrinkwrap` (npm would read that package's own list of packages, which the list does not pin).
- `engines` is the package's `engines.node`, letter for letter.
- `packages` is the number of entries under `packages` of the module's own `npm-shrinkwrap.json`: the root, which is the module itself, and every other entry not marked `dev: true`; an optional package counts, whether or not npm places it on a person's machine. A shrinkwrap with no root entry (`""`), a root entry that carries `dev`, `optional`, `devOptional` or `peer` at all, and a root entry whose `name` or `version` is not the module's own are each refused, and so is a placed package whose entry is marked `dev: true`. `installScripts` is the set of those counted entries whose shrinkwrap entry declares install scripts (`hasInstallScript`), each written `name@version` (one that sits at two places is written once, the root by the module's own name and version), sorted. `installedBytes` is the bytes the check's install puts on the disk (within 1 percent) on the check's machine (Linux, x64); another system's optional packages can make an install larger or smaller. npm runs none of those scripts. The check also holds what npm placed to that list: a subset of it, and every counted package declares install scripts if and only if its shrinkwrap entry flags it, and a difference either way is refused by name. That is read from the disk of a second install, in its own folder, with the same command line, from the same lock with the fields `os`, `cpu`, `libc` and `engines` removed from every entry: npm then places every pinned package, one it leaves out on the check's machine included, each pinned file held to its integrity. A counted entry the second install did not place is refused by name. `listen-fire add` holds an installed entry to the same two counts.
- `source` and `revision` are the repository and the whole commit that the signing certificate of npm's provenance names. Publish with provenance from GitHub Actions: trusted publishing adds it.
- `hosts` is the hosts your module reaches, the same list as `lfNode.reaches` in the package's `package.json`. A package that may reach any host declares `"lfNode": { "reachesAnyHost": true }` instead; its entry then has `"hosts": []` and a `reachesAnyHost` sentence. listen-fire's module export writes `lfNode`. A Node package without it, or with both forms, is refused. Nothing limits a Node module to the hosts it declares.
- `holdsKey` is one sentence, 1 to 300 characters, for a module that holds a signing key itself and signs with it.
- An entry with only a `node` block has no `address` and no `versions`. An entry may have both blocks; a version is in one of them, never both. The `node` block comes last.

You do not need to work the figures out. Write the entry with your best guess, open the pull request, and the job's log prints `Write the facts of <version> as the check found them:` with the values to copy.

The check runs one job, "node version checked", for each Node version you add, at most 20 in one pull request. It fetches the version from the npm registry, installs it the way `listen-fire add` does, with install scripts off, and compares every fact with what it measured or read. Each Node version gets a line a reviewer reads, so a pull request with one is never "Only new versions". A listed Node version keeps every fact, as a listed component keeps its checksum.

The install script list is worked out on Linux x64. If `listen-fire add` on another machine finds a package that declares an install script and is not in that list, it refuses your module there. A package whose build file (`binding.gyp`) appears only on some machines therefore makes your module fail to install on them.

## A module that cannot name the hosts it reaches

Most modules name every host they send requests to, in `lf.reaches` and in `hosts`. Declare `reachesAnyHost` only when the vendor does not document a host your module must reach. For example, Attio answers a file download with a signed link on a host its documentation does not name.

Add the same field to your `package.json` under `lf`, and to your entry, in the same words:

```json
{
  "name": "@acme/files",
  "address": "ghcr.io/acme/files",
  "hosts": [
    "api.acme.example"
  ],
  "reachesAnyHost": "Acme answers a file download with a signed link on a host its documentation does not name.",
  "source": "https://github.com/acme/files",
  "versions": {
    "0.1.0": "sha256:5a4cbd87…"
  }
}
```

- `reachesAnyHost` is one sentence of 1 to 300 characters that says why the module cannot name its hosts. It is not `true` and not `false`: any text is a sentence, including the text `false`.
- Keep every host you can name in `hosts`. The field adds to that list. It does not replace it.
- The field sits after `hosts` and before `source`.
- The check refuses a value that is not text, an empty value, a value of only spaces, and a value over 300 characters. It also refuses a misspelling such as `reachesAnyhost`, and says the right spelling.
- A reviewer reads your sentence, and a change to it, as a change to the module's reach. Every listed version is added again when the field appears, changes or goes.

## Changing the hosts or the address

If a new version sends requests to a new host, the same pull request adds the host to `hosts`, and a reviewer reads that change. A project that has the module does not take that version by updating. The person runs `listen-fire add @acme/weather@<version>`, which shows the new host and asks.

If you move the module to another address, publish every listed version there first. The check adds each listed version from the new address, so each must have the same checksum there. A project that has the module keeps its old address. Updating it stops and says to remove the module and add it again.

The check adds every listed version again whenever `hosts` or `address` changes. So you cannot drop a host that a listed version still sends requests to.

A module's name never changes. A new name is a new file, reviewed as a new module.

## Removing a version or a module

Only a maintainer removes a version or a module's file, by hand: for example, a release found to be harmful. The check fails a pull request that does it, and one that adds a removed version or module again. [MAINTAINING.md](MAINTAINING.md) says how a maintainer removes one, and restores one.

A project that has a removed version keeps running it, because its `lf.lock` pins that exact file. Updating and adding by name no longer offer the version. When a module's file is removed, adding it by name stops, and updating it says it is no longer listed.
