# The package registry for listen-fire

Every module you can add to a [listen-fire](https://github.com/listen-fire/listen-fire) project by name is listed here. A module connects your programs to a system, such as Airtable or a weather service.

> The registry is empty for now. It opens for modules when the first listen-fire release that reads it is out.

Say your team checks a weather service each morning, and someone has written a module for it, `@acme/weather`. You add it to your project by its name:

```
$ listen-fire add @acme/weather
```

You see the hosts the module may send requests to, and you decide whether to add it. Your project then records the exact file you got in `lf.lock`, so everyone on your team installs the same one.

## What you get when you add a module by name

- You are offered only the versions listed here.
- You get the exact release that was listed. An author cannot swap the file of a version once it is listed.
- The module can send requests only to the hosts listed for it, and to any address you give it yourself when you connect it.

## Who reviews a module

A reviewer reads a module's source before it is listed, and again whenever its hosts or its address change. They check that each host belongs to the system the module is for. A new version that keeps the same hosts and address is listed without a new review.

## A module that is not listed

You can add any module by its address:

```
$ listen-fire add ghcr.io/acme/weather
```

You are told the module is not listed, you see the hosts it may send requests to, and you decide.

## Your project runs without the registry

Installing, checking and running your programs never read the registry. You need it only to add a module by name, or to update one you added by name.

To use your own copy of the registry, set `LF_MODULES_LIST` to the address of its `list` folder.

## What the registry holds

The `list` folder holds one small file for each module, named after it: `list/@acme/weather.json`. Each version in it is one of two kinds, and the block it sits in says which.

**A WebAssembly component** (`versions`). listen-fire runs it inside its own process, and sends its web requests only to the hosts it declares. The file says:

- where the module is published, such as `ghcr.io/acme/weather`;
- the hosts the module may send requests to;
- each version, with the checksum of that release.

**A Node module** (`node`). npm installs it and its packages on your machine, as your user, and it runs as a program of its own. listen-fire does not limit what it does: it can reach any address, read and write any file your user can, and start other programs. The file says, for each version:

- the npm package and the version, with the checksum of its file;
- how many packages: the module and every package its list pins that an install could place, an optional package for another system included; and how many bytes the check's install puts on the disk on the check's machine (Linux, x64); another system's optional packages can make an install larger or smaller;
- the packages that declare an install script, which npm does not run (the list is worked out on Linux x64; after the install `listen-fire` reads your own disk and refuses when a package there declares an install script the list does not name);
- the repository and the commit it was built from, as the signing certificate of npm's provenance gives them;
- the Node versions it runs on;
- the hosts the package declares it reaches (or that it may reach any host), and, when it holds a signing key itself, a sentence that says so.

The check of this registry installs every Node version itself, and refuses an entry whose facts differ from what it found.

No module's code is here. Each module lives in its author's own repository.

## Get your module listed

[CONTRIBUTING.md](CONTRIBUTING.md) says how: you publish the module, then open a pull request that adds its file.

## Maintaining the registry

[MAINTAINING.md](MAINTAINING.md) is for the people who merge pull requests here.
