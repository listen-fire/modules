# The listen-fire modules list

> The first listen-fire release that reads this list is not out yet. Until it is, the list holds no module, its check cannot run, and it takes no pull request for a module.

Say your team checks a weather service each morning, and someone has written a listen-fire module for it, `@acme/weather`. You add it to your project by its name:

```
$ listen-fire add @acme/weather
```

listen-fire looks the name up in this list. The list says where the module is published, so listen-fire fetches it from there, shows you the hosts it may send requests to, and asks before it adds anything. Your project's `lf.lock` then pins the exact file you got.

## What the list holds

The `list` folder holds one small file for each module, named after it: `list/@acme/weather.json`. The file says three things:

- where the module is published, such as `ghcr.io/acme/weather`;
- the hosts the module may send requests to;
- every version the author released, each with the checksum of that release.

No module's code is here. Each module lives in its author's own repository.

## What listen-fire checks when you add a module by name

- It offers only the versions the file lists.
- It installs a release only when its checksum is the one the file records. So an author cannot swap the file of a version once it is listed.
- It refuses a version whose manifest names a host the file does not list, with or without `--yes`. `listen-fire update` refuses it too.

When your programs run, listen-fire holds each module to the hosts its manifest names, and to any address you give it when you connect it. The checksum covers the manifest, so those are the hosts listen-fire checked against the list.

## What a review covers

A reviewer reads a module's source before it is listed, and again whenever its hosts or its address change. They check that each host belongs to the system the module is for. A later version that keeps the same hosts and address is listed without anyone reading its source. Nobody can prove that a published file was built from the source they read. What listen-fire enforces is the checksum and the hosts the list records.

## A module that is not in the list

You can add any module by its address:

```
$ listen-fire add ghcr.io/acme/weather
```

listen-fire then reads no list. It tells you the module is not from the modules list, shows you the hosts it may reach, and asks.

## When the list cannot be reached

Your project keeps working. Installing, checking and running your programs read `lf.lock` and `lf-modules/`, never the list. Only two things need it: adding a module by name, and updating a module you added by name. Each says why it stopped.

To read your own copy of the list, set `LF_MODULES_LIST` to the address of its `list` folder.

## Get your module listed

[CONTRIBUTING.md](CONTRIBUTING.md) says how: you publish the module, then open a pull request that adds its file.

## Maintaining the list

[MAINTAINING.md](MAINTAINING.md) is for the people who merge pull requests here.
