# The package registry for listen-fire

Every module you can add to a [listen-fire](https://github.com/listen-fire/listen-fire) project by name is listed here. A module connects your programs to a system, such as Airtable or a weather service.

Say your team keeps its customers in Airtable. You add the Airtable module to your project by its name:

```
$ listen-fire add @lf/airtable
```

You see the hosts the module may send requests to, and you decide whether to add it. Your project then records the exact file you got in `lf.lock`, so everyone on your team installs the same one.

## What you get when you add a module by name

- You are offered only the versions listed here.
- You get the exact release that was listed. An author cannot swap the file of a version once it is listed.
- The module can send requests only to the hosts listed for it, and to any address you give it yourself when you connect it.
- A few modules cannot name every host, because the vendor serves files from hosts it does not document. Such a module's file here says so in one sentence, and you see that sentence before you decide.

## What is listed

You need listen-fire 0.18.0 or later. These modules each connect your programs to one system:

| Add it by this name | What it connects |
|---|---|
| `@lf/affinity` | Affinity: organizations, people, opportunities, lists, notes and files |
| `@lf/airtable` | Airtable: bases, tables, records and attachments |
| `@lf/attio` | Attio: objects, records, lists, notes, tasks, comments and files |
| `@lf/dealroom` | Dealroom: companies, investors, people and funding rounds, read only |
| `@lf/dropbox` | Dropbox: folders and files |
| `@lf/evertrace` | Evertrace: signals about founders, saved searches and lists |
| `@lf/github` | GitHub: notifications, repositories, pull requests and issues |
| `@lf/gmail` | Gmail: one mailbox, its search, messages, sends, replies and drafts |
| `@lf/google-drive` | Google Drive and Google Sheets |
| `@lf/granola` | Granola: meeting notes |
| `@lf/jev` | Jev: two classifiers, `jev.score` and `jev.classify` |
| `@lf/mailgun` | Email that arrives through Mailgun |
| `@lf/mcp` | Any remote MCP server: its tools become types your programs read and write |
| `@lf/pdf` | Draws text as a PDF file |
| `@lf/resend` | Email that arrives through Resend |
| `@lf/slack` | Slack: channels, history, threads, users, files and reactions |
| `@lf/stripe` | Stripe: customers, invoices, subscriptions and charges, and its webhook events |
| `@lf/telegram` | Telegram: the messages a bot receives, and the replies and files it sends |
| `@lf/webhook` | Incoming webhooks from any sender |
| `@lf/whatsapp` | WhatsApp: the messages a number receives, and the replies, reactions and media it sends |

Some modules fill a role on the host instead, such as the language model your programs ask. You add one with the role in front of its name:

```
$ listen-fire add models=@lf/anthropic
```

| Add it by this name | The role it fills |
|---|---|
| `files=@lf/s3` | Files, kept in an S3 compatible store |
| `judge=@lf/model` | The judge, answered by a language model |
| `limiter=@lf/postgres` | The rate limiter, kept in Postgres |
| `models=@lf/anthropic` | Language models, from Anthropic's Messages API |
| `models=@lf/gemini` | Language models, from Google's Gemini API |
| `models=@lf/openai` | Language models, from OpenAI's Chat Completions API |
| `ocr=@lf/gemini` | Reading text out of documents, with Google's Gemini API |

This table is kept by hand. The [`list`](list) folder is what listen-fire reads.

## Who reviews a module

A reviewer reads a module's source before it is listed, and again whenever its hosts or its address change. They check that each host belongs to the system the module is for. A new version that keeps the same hosts and address is listed without a new review.

The modules under `@lf/` are published by the listen-fire project itself. The project lists them without a second reviewer: you already trust the project when you run listen-fire.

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

The `list` folder holds one small file for each module, named after it: `list/@acme/weather.json`. A module that fills a role has the role in front: `list/models=@lf/anthropic.json`. Each version in it is one of two kinds, and the block it sits in says which.

**A WebAssembly component** (`versions`). listen-fire runs it inside its own process, and sends its web requests only to the hosts it declares. The file says:

- where the module is published, such as `ghcr.io/acme/weather`;
- the hosts the module may send requests to, and its sentence saying why when it cannot name them all;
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
