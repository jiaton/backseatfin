# Telegram: send links to the car

Optional, and only with the BackseatFin server ([youtube.md](youtube.md)). Send a video link
to your server's own Telegram bot, and it shows up in the car, exactly like a link sent from
the app's Send page. It's handy where the app isn't in the phone's Share menu (an iPhone, a
computer), or for forwarding a video someone sent you.

Each self-hoster makes their own bot (free, about two minutes). Nothing new is opened to the
internet: the server asks Telegram for messages, Telegram never calls the server.

## Set it up

1. In Telegram, open **[@BotFather](https://t.me/BotFather)**, send `/newbot`, and pick a name
   and a username (it has to end in `bot`).
2. BotFather answers with the bot's **token**, like `123456789:AAExample…`. It's a password:
   whoever has it controls the bot and can read what is sent to it.
3. Put it in `.env`, then `docker compose up -d`:

   ```sh
   TELEGRAM_BOT_TOKEN=123456789:AAExample…
   ```

4. Optional: BotFather → `/setjoingroups` → **Disable**. The bot ignores groups and channels
   anyway.

The server needs to reach `https://api.telegram.org`. Use a bot of its own for each server: two
programs reading the same bot take each other's messages.

## Connect a profile

**Settings → Telegram → Connect Telegram** gives a link that works once, for 10 minutes: tap
**Open Telegram** on the phone, or scan the QR code from a computer or the car, then tap
**Start** in the chat. The bot answers with the profile's name.

- A profile has one chat, and a chat belongs to one profile. Connecting again replaces the old
  one.
- Whoever opens the link first is connected, so don't pass it on.
- `/stop` in the chat, or **Settings → Telegram → Disconnect**, ends it. The owner sees in
  **Members** which profiles are connected, and can disconnect one on its page; removing a profile removes its connection.

## Send

Send or forward a message with a link in it (a photo's caption counts too). The first supported
link goes to the car: YouTube's, and those of the [extensions](extensions.md) you installed. The
bot answers "Sent to the car: …", or why not. It answers 10 messages a minute per chat, in the
language of your Telegram app when BackseatFin has it, else in English.

A message sent while the server is off arrives when it's back, if that's within a day (Telegram
keeps messages for 24 hours). One that was being handled when the server stopped is handled
again, so its answer may come twice.

## What is kept

The database holds the profile, the chat's and the account's Telegram ids, and the date it was
connected. Messages aren't stored or logged; the video goes to the profile's inbox (the newest
10). The messages themselves pass through Telegram and stay in the chat there. The app's
`/privacy` page says so too.

## When it doesn't work

`docker compose logs backend | grep telegram`:

| Log | Meaning |
|---|---|
| `TELEGRAM_BOT_TOKEN isn't a bot token` | It was copied incompletely, or with something around it. |
| `HTTP 401` or `HTTP 404` | Telegram doesn't know the token: it's mistyped, or was revoked in BotFather. |
| `HTTP 409` | Another program reads the same bot, or it has a webhook. |
| `ConnectError`, `ConnectTimeout` | The server can't reach `api.telegram.org`. |

It keeps trying, at most 5 minutes apart, and logs `working again`. If the token got out: BotFather
→ `/revoke`, then put the new one in `.env`. The connected chats stay connected.
