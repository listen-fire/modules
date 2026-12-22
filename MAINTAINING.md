# Maintaining the registry

This page is for the people who merge pull requests here. Every listen-fire that adds a module by name reads its file in this registry: where to fetch the module, and the checksum each release must have. So what you merge reaches every project that adds the module from then on.

## Merging a pull request

The check "list checked" runs on every pull request. Its summary starts with one of two sentences:

- **Only new versions, and listen-fire accepted each one.** The pull request adds versions to modules already listed, and changes nothing else. Merge it without reading source when the check is green and the pull request changes one file under `list/`.
- **A maintainer reads every line below.** Read each line before you merge. A new module, a new host, a new address and a new source link each mean reading the module's source, as [CONTRIBUTING.md](CONTRIBUTING.md) says.

A pull request that changes any file outside `list/` always fails the check, and its summary names the files. Read every file of it. A change to the scripts or the workflow is merged as described below.

Merge with "Squash and merge", the only method this repository allows. The pull request then lands on `main` as one commit, holding the files the check read.

## Who may go around the branch rule

Only the people the ruleset on `main` names may push to `main` directly, or merge a pull request whose check failed. They do it for three things, each below, and for nothing else:

- removing a harmful version or module;
- restoring a version or module;
- changing the scripts or the workflow.

## Reviewing a module that fills a role

A module that fills a role is added as `limiter=@acme/postgres`. Its file is `list/limiter=@acme/postgres.json`, with `"role": "limiter"` and `"name": "@acme/postgres"`. [CONTRIBUTING.md](CONTRIBUTING.md) shows the whole file.

- The check refuses a role that is not one of the ten, a `name` that holds a role, a path and a `role` that disagree, and a name under `@builtin/`. Its message says what the file should hold.
- Read a role module's source as you read any new module's. It fills a part of the host, so read what it does with the data the host gives it, as well as the hosts it lists.
- Every command on this page takes the role's path: `node scripts/check-entry.mjs . list/limiter=@acme/postgres.json`, and `git log -p -- list/limiter=@acme/postgres.json`. The commit message says the written name: `remove limiter=@acme/postgres 0.2.0: <why>`.
- A change that adds or drops `role` in an existing file fails the check. A role never changes, so ask for a new file.
- `node --test test/roles.test.mjs` runs the cases for role entries, on this machine, with no network and no listen-fire program.

## Reviewing a module that reaches any host

A module may declare `"reachesAnyHost": "<one sentence of why>"` in its entry and in its own manifest. [CONTRIBUTING.md](CONTRIBUTING.md) shows the entry.

- The check accepts text of 1 to 300 characters. It refuses `true`, `false`, an empty value, a value of only spaces, a value that is not text, and a misspelled name. The text `false` is a sentence, so it passes.
- For a new entry, the check prints a line that starts with the module's name and "may send requests to ANY host", with the sentence. When the field appears, changes or goes, it prints a line that says so, and adds every listed version again.
- The sentence is the author's text. The check prints it with control characters and line breaks as escapes, so read the entry file for the real text.
- Before you accept it, confirm that the sentence says why the module cannot name its hosts, and that the vendor documents no host for this. Read where the source sends each request. Check that the module's own manifest declares the same field with the same text. The check cannot read the manifest. `listen-fire add` refuses a module whose manifest and entry differ.
- Ask the author to keep every host they can name in `hosts`.
- `node --test test/check-entry.test.mjs` runs the cases for this field, on this machine, with no network and no listen-fire program.

## Reviewing a module that runs on Node

A version in an entry's `node` block is an npm package that runs as a program of its own: listen-fire does not limit what it reaches, reads or starts. [CONTRIBUTING.md](CONTRIBUTING.md) shows the entry.

- The run has three jobs. "entries checked" reads every entry as before, and adds each component version with `listen-fire add`. "node version checked" runs once for each Node version the change adds. "list checked" works out again from the pull request's commits which Node versions it sends, and passes only when "entries checked" passed and, if it sends any, "node version checked" passed; it is the required check, as before.
- The Node job's summary has three parts, each under its heading. "What this check measured or compared": what it installs, the size, the install scripts npm did not run, the repository and commit, and one sentence of what npm verified and what nothing verified. "What the package itself declares": the Node it needs and the hosts it names, read from what npm unpacked, with the sentence that nothing limits the module to those hosts and nothing checks them against what the module does. "What the entry's author states, and nothing checks": the source link, the reason for any host, and the key sentence. Read all three before you merge.
- An entry for a module that may reach any host is written with the any host sentence (`reachesAnyHost`) and `"hosts": []`. The check requires that pair; listen-fire's reader accepts it.
- "source <repository> at <commit>" says who signed the file. A publisher who controls a repository and a workflow gets a real certificate naming that repository and commit for any bytes they publish. That the source at that commit produces the published file is your reading, not the check's.
- Left as they are: the check and `npm audit signatures` fetch the provenance bundle in two separate requests and never compare them. A push by a maintainer that touches a file outside `list/`, or changes the hosts of an entry with more than 20 Node versions, fails the cap of 20; split it.
- The limits of 214 characters on a name and 64 on a version apply to an entry with a `node` block only; a component entry is judged as before.
- What the job compares: the file is the one the entry's integrity names; it carries its shrinkwrap; the install `listen-fire add` does places that tree (an optional package npm leaves out for this machine may be absent) and nothing else in any `node_modules` folder; the package.json and shrinkwrap npm placed are byte for byte the ones the check read; each fact equals what the check measured or read (the package count is the number of entries under `packages` of the module's own `npm-shrinkwrap.json`: the root, which is the module itself, and every other entry not marked `dev: true`; an optional package counts, whether or not npm places it on a person's machine. A shrinkwrap with no root entry (`""`), a root entry that carries `dev`, `optional`, `devOptional` or `peer` at all, and a root entry whose `name` or `version` is not the module's own are each refused, and so is a placed package whose entry is marked `dev: true`. The install script list is the set of those counted entries whose shrinkwrap entry declares install scripts (`hasInstallScript`), each written `name@version` (one that sits at two places is written once, the root by the module's own name and version), sorted. What npm placed is a subset of that list, and every counted package declares install scripts if and only if its shrinkwrap entry flags it, read from the disk of a second install from the same lock with `os`, `cpu`, `libc` and `engines` removed from every entry, which places every pinned package, one npm leaves out on the check's machine included; a counted entry it did not place is refused by name); the provenance statement is about this file, and its signing certificate names the entry's repository and commit; `npm audit signatures --json` names the version as verified.
- What it cannot prove: that the source does what it says, that the module reaches only the hosts it declares, and what the key sentence claims. Read the source for those.
- Today the job's install step mirrors `listen-fire add` (`scripts/install-like-listen-fire.mjs`). listen-fire 0.18.0, which `programs.json` names, knows the Node kind. Running that release in place of the mirror is a change of its own: the skipped test in `test/node-version.test.mjs` names it.
- `node --test test/node-entry.test.mjs test/node-version.test.mjs test/node-provenance.test.mjs test/list-checked.test.mjs test/workflow.test.mjs` runs the cases on this machine, against a registry on 127.0.0.1, with no network. The provenance answer there is a fixture with a stand in certificate, not signed, so `npm audit signatures` cannot pass in the tests.

## What the install script line does not hold

Each Node version lists the packages that declare an install script. The check works that line out on one machine: its own runner, Linux on x64. It reads the line from the packages npm placed there.

On another machine the same line can be false, because the same package file can unpack differently. Three ways are known:

- A package's file holds an entry named `package\binding.gyp`. On Linux npm skips it. On Windows it lands as `binding.gyp` at the package's root, and `binding.gyp` is the build file npm runs node-gyp for.
- A package's file holds a file whose name only a disk that ignores letter case or accents reads as `binding.gyp`, such as one with a dotless i in "binding". Linux sees a different file. Such a disk sees the build file.
- A package's file writes a file into the folder of another package the list pins. Whether that file is still there afterwards depends on the order in which npm unpacks the two.

`listen-fire add` runs npm with install scripts off, always, so none of these runs a script during an install. After the install, `listen-fire` reads the person's own disk, and refuses the install when a package there declares an install script that the list does not name.

For a review, read the line as a fact about Linux on x64, not as a promise about every machine. For a module whose author you do not know, open any package in its list that ships a `binding.gyp` or a file with an odd name.

listen-fire has no Windows build today.

## Removing a harmful version or module

Remove one version when that release is broken. When the author or their container registry is the threat, remove the whole module. Otherwise the author can list the same code as their next version, in a pull request of one line that gets "Only new versions". A removed module cannot come back through a pull request.

1. `git switch main && git pull --ff-only`
2. In `list/@acme/weather.json`, delete the version's line, and fix the comma of the line above it. To remove the module's only version, or the whole module, delete the file instead: an entry with no version fails the check of your push.
3. `node scripts/check-entry.mjs . list/@acme/weather.json` prints one line of JSON when the file is written right, and says what is wrong when it is not. Skip this step when you deleted the file.
4. `git commit -am "remove @acme/weather 0.2.0: <why>"`
5. `git push origin main`
6. Open the push's run of "list checked". Its summary reports the removal.

A project that has the removed version keeps running it, because its `lf.lock` pins that exact file. `listen-fire update` and a new `listen-fire add` no longer offer it. When the whole module is removed, adding it by name stops, and updating it says it is no longer listed.

From then on the check fails any pull request that adds the version or the module again, and names your commit.

## Restoring a version or module

Restore one this way when it was removed by mistake. The same steps free a version or a name that was blocked by mistake. That happens when one commit on `main` listed it and a later one took it out, as a merge that keeps a pull request's commits can do. From then on the check refuses it in every pull request. Read the pull request that asks for it, and in step 3 add its line, or its file, by hand.

1. `git switch main && git pull --ff-only`
2. `git log -p -- list/@acme/weather.json` shows the commit that removed it, and the line it had.
3. For a version, put its line back as it was, newest version first. For a whole module, `git checkout <that commit>~1 -- list/@acme/weather.json`.
4. `node scripts/check-entry.mjs . list/@acme/weather.json`
5. `git add list/@acme/weather.json && git commit -m "restore @acme/weather 0.2.0: <why>"`
6. `git push origin main`
7. The push's summary reports what you restored.

## Changing the scripts or the workflow

The check of a pull request runs the scripts on `main`, never the pull request's own. So a pull request that changes them fails its own check.

1. Open a pull request with the change.
2. Someone other than its author reads every file it changes, and approves it. `.github/CODEOWNERS` makes the owner the reviewer of every path outside `list/`, so the owner reads it. When the owner wrote the change, GitHub does not let them approve it, so another maintainer reads every file and approves it.
3. Run `node --test test/*.test.mjs`, then the proof script, `scripts/against-local-engine.sh <engine checkout> <listen-fire program>`. It runs the check on pull requests and pushes made on this machine, against the engine's fake container registry, with no network. It needs `ruby` (to read the workflow), Node 24.23.0 (the version in `.nvmrc`), an engine checkout with its weather test module built, and a listen-fire built from that checkout. It ends with `== every step passed`.
4. Merge the pull request, going around the branch rule.
5. The push to `main` runs the new scripts, and adds the newest version of every module again.

## A push to main

Every push to `main` runs "list checked" too, and its summary reports what changed. It does not fail for a version or a module that was removed, restored or given another checksum, because those are the changes maintainers make by hand. It fails when a file under `list/` cannot be read, or when listen-fire refuses a listed version. Either one means people cannot add that module now, so look at once.

It also fails when the commit before the push is missing from `main`'s history. Force pushes and deleting `main` are blocked, so find out how that push happened.

Every version ever listed stays in `main`'s history, and that history is how the check knows a version was removed.

## Three things never to add to the workflow

The check runs on GitHub's `pull_request_target` event, so it runs `main`'s copy of the workflow and the scripts, never the pull request's. It fetches the pull request's head commit into `main`'s checkout without checking it out, and reads it through git. So the job holds no secret, its token can only read the repository, and nothing from the pull request runs. That depends on all three of these:

1. The workflow has no secret, no environment, and no permission beyond `contents: read`.
2. No step checks out the pull request's files, runs, sources or installs anything from them, or puts text from the pull request into a shell command.
3. The workflow has no `pull_request` and no `merge_group` trigger. Each runs the pull request's own copy of the workflow and the scripts, so a pull request could edit its own check again. If GitHub does not count the `pull_request_target` run as the required check, fix the settings, never the triggers.

## Settings this repository relies on

1. A ruleset on `main`:
   1. changes go through a pull request, with one approval;
   2. an approval is dismissed when new commits are pushed;
   3. an approval is needed for the most recent push, so the person who pushed it cannot be the one who approves it;
   4. review from code owners is required;
   5. the check "list checked" is required, from GitHub Actions. It is the last of the workflow's three jobs, and passes only when the other two did;
   6. a branch must be up to date with `main` before it is merged. The check compares the pull request's head with `main`, and that head is what merges only when the branch contains `main`;
   7. force pushes and deleting `main` are blocked;
   8. only named maintainers may go around it.
2. No merge queue. A merge queue runs the check on `merge_group`, from the pull request's own copy of the workflow.
3. Only squash merging is allowed. With "Rebase and merge", every commit of a pull request lands on `main` unchecked, and one that lists a version in one commit and takes it out in the next makes the check refuse that version for good.
4. `.github/CODEOWNERS` names the owner of every path outside `list/`.
5. In the settings for Actions:
   1. the workflow token can only read the repository;
   2. Actions cannot create or approve pull requests;
   3. only actions made by GitHub are allowed;
   4. a workflow from a fork waits for a maintainer's approval before it runs.
   5. a policy (Settings, Actions, Policies) lets `.github/workflows/check.yml` run on `push` and on `pull_request_target`, and on nothing else. GitHub blocks `pull_request_target` on a public repository until a policy allows it, and the check then never starts on a pull request.
6. The repository has no secrets and no environments.
7. `programs.json` names a listen-fire release, and the checksum of its installer.

## Before the registry takes its first pull request

Each of these needs GitHub itself.

1. Make "list checked" a required check. Every other setting in [Settings this repository relies on](#settings-this-repository-relies-on) is set. `programs.json` names a listen-fire release, so the check can pass. Make it required once it has passed on one pull request.
2. Pin each action in `check.yml` to a full commit. Today each is pinned by a version tag (`actions/checkout@v4`, `actions/setup-node@v4`), and a tag can be moved to another commit.
3. When `setup-node` moves past v4, turn its cache off. Later versions keep a cache that other workflows share.
4. Check that the ruleset accepts the `pull_request_target` run of "list checked" as the required check on a pull request. Its check run may attach to the base commit, not to the pull request's head. If it does not count, fix the settings, never the triggers.
5. Check what GitHub does when a fork's own `pull_request` workflow reports a job named "list checked": whether that run can pass the required check. Code owner review of `.github/` and approval of workflows from forks must both be on.
6. Check that the job can fetch a fork's pull request without a token: `git fetch origin refs/pull/<number>/head`, with `persist-credentials: false`.
7. Check that `refs/pull/<number>/head` already holds the new head when the event fires. If it does not, the run for a new push fails once, and running it again passes.
8. Check on a real runner that `::stop-commands::` stops the runner from acting on an `::error::` line inside the block.
9. Check whether a stranger's pull request starts "list checked" before a maintainer approves the run. The approval setting holds back a fork's own workflows. This check runs from `main`, and it is safe either way: it runs nothing from the pull request.
10. Check whether the ruleset's list of who may go around it can name single people, or only roles, teams and apps. A team of maintainers works either way.
11. Check whether GitHub accepts a pushed tree that names one path twice. The check refuses one either way.
12. Check whether `git lfs` is set up for every repository on `ubuntu-latest`. The fetch writes no file, so no filter runs either way.
