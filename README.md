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

The `list` folder holds one small file for each module, named after it: `list/@acme/weather.json`. The file says three things:

- where the module is published, such as `ghcr.io/acme/weather`;
- the hosts the module may send requests to;
- every version the author released, each with the checksum of that release.

No module's code is here. Each module lives in its author's own repository.

## Get your module listed

[CONTRIBUTING.md](CONTRIBUTING.md) says how: you publish the module, then open a pull request that adds its file.

## Maintaining the registry

[MAINTAINING.md](MAINTAINING.md) is for the people who merge pull requests here.
