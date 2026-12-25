# Extensions

An extension adds to BackseatFin without a fork: another video source with its API, its
screens, its Settings card and its videos in the player. It has two halves, and either can
be used alone:

- **Server**: a Python package installed next to the server. It's found at startup through
  its entry point.
- **App and player**: a TypeScript module built into the web files. There is no loading of
  extensions in the browser: you build your own web image.

With no extension installed, nothing changes.

An extension is code you run with the server's full rights: it can read the database and
every key. Install only what you trust.

The example here is made up: "Example Videos", from `example.com`. It's in the repository,
and the tests run it: `backend/tests/example_extension.py` and
`frontend/src/extensions/example/`.

## The server half

A package with a `register` function, named in the entry point group
`backseatfin.extensions`:

```toml
# pyproject.toml
[project]
name = "backseatfin-example"
version = "0.1.0"

[project.entry-points."backseatfin.extensions"]
example = "backseatfin_example:register"

[build-system]
requires = ["setuptools>=77"]
build-backend = "setuptools.build_meta"

[tool.setuptools]
packages = ["backseatfin_example"]
```

Don't list BackseatFin as a dependency: it isn't on PyPI, and the image has it.

```python
# backseatfin_example/__init__.py
from app.extensions import ExtensionContext

from .routes import router            # APIRouter(prefix="/example")
from .source import ExampleLinks, ExampleResolver, forget, refresh, resume_point


def register(ctx: ExtensionContext) -> None:
    ctx.include_router(router)
    ctx.add_resolver("example", ExampleResolver())
    ctx.add_link_resolver(ExampleLinks())
    ctx.add_resume_point("example", resume_point)
    ctx.add_image_hosts("img.example.com")
    ctx.add_refresh_step("new videos", refresh)
    ctx.on_profile_removed(forget)
```

| `ctx.` | What it does |
|---|---|
| `include_router(router)` | Mounts it under `/api`: `/api/example/…`. The app's own routes win over the same path and method. |
| `add_resolver(kind, resolver)` | Plays the stream source `<kind>:<id>`. `resolver.resolve(…)` answers a `ResolvedInput` (`app.stream.ports.SourceResolverPort`). A kind that exists already is refused. |
| `add_link_resolver(resolver)` | Lets links of the source be sent to the car: see "Send to car" below. |
| `add_resume_point(source, resume_point)` | Where a profile stopped in a sent video, so Play goes on from there: see "Send to car" below. |
| `add_image_hosts(*patterns)` | Lets `/api/tube/image?u=…` fetch from `img.example.com`, or `*.example.com` for every host under it. |
| `add_refresh_step(name, step)` | Runs `async step(session)` after each round of the refresh loop (`FEED_REFRESH_INTERVAL_SECONDS`), for at most 10 minutes. |
| `on_profile_removed(hook)` | Runs `async hook(session, profile_id)` just before a profile goes, its devices signed out already: delete everything kept for it, within 20 seconds (all hooks together: 40). It must be safe to run twice. Code that blocks isn't interrupted by the limit: `asyncio.to_thread`. |
| `settings`, `secrets_key` | The server's settings and the key for `app.core.secrets` (`None` when there is none), to read. |

`register` runs once, after the app's own services exist and before the tables are created.
Keep it quick, with no network: the server isn't up yet.

- **Paths**: keep to your own, `/api/example/…`. Nothing enforces it: a new path under
  `/api/auth/`, or another method on one of the app's paths, would be mounted too.
- **Sign-in**: nothing enforces it. **A route without one of these dependencies is public.**
  Use the app's, `Depends(current_profile)` for a profile's own
  data, `Depends(require_owner)` for the owner only. Answer 401 or 403 only for a wrong
  credential of BackseatFin itself; the reverse proxy may ban on them
  ([why](reverse-proxy.md)). What another service refused is a 409 or 503.
- **Blocked for now**: when the source refuses the server for a while, a stream resolver raises
  `SourceBlockedError("example_blocked")`, and a route answers 503 with
  `{"detail": {"reason": "example_blocked", "message": "…"}}`. Any reason that ends in `_blocked`
  (small letters, digits, `_`; at most 123 characters) is never retried by itself: the player
  says it with a Retry button (`blocked` in the app half), and the app's queries wait too.
  Any other message in a `SourceBlockedError` reads as "All streams are busy".
- **Per-profile accounts**: a resolver finds the profile that's watching in
  `viewer.profile_id`. Never trust a profile id from the request. It's `None` for someone
  signed in to Emby only (the Emby car host): refuse with `SourceUnavailableError` if the
  source needs an account.
- **Tables**: SQLModel classes that `register`'s module imports are created at startup.
  Import them all there: one imported later isn't checked, and could stop the app's queries. Start their
  names with your extension's name, and add a `profile_id` to what belongs to a profile.
  There's no migration tool: a new column on a table that exists is yours to add.
  No `Relationship` or foreign key to the app's own tables: `profile_id` is a plain column.
  A relationship would tie the app's classes to yours, and their queries would fail with it.
  Two entry points of one package must not share a module with tables: if the first one is
  skipped, its tables go, and the second would run without them.
- **Database**: never leave a write uncommitted across an `await`. SQLite's write lock would be
  held meanwhile.
- **Settings**: your own `pydantic_settings.BaseSettings` class. All of `.env` is in the
  server's environment.
- **Secrets**: `secrets.encrypt(ctx.secrets_key, "example", profile_id, token)` with your
  extension's name as the purpose. Never put a credential in a URL or a log line.
- **Blocking calls** go in `asyncio.to_thread`.
- **WebSockets**: the web image passes them on for the stream only (`/api/stream/ws`), not
  for an extension's routes.

### Send to car

A phone sends a link, or text with links in it, and the video shows up in the car. YouTube's
links are looked at first, then every extension's link resolver gets the links one after the
other, and the first card wins:

```python
from app.inbox.ports import LinkCard, LinkRefusedError


class ExampleLinks:
    async def resolve(self, url: str) -> LinkCard | None:
        if url.startswith("https://videos.example.com/members/"):
            raise LinkRefusedError(
                "example", "members_only", "That video is for members of example.com.",
                words={"zh": "这个视频仅限 example.com 会员观看。"},
            )
        found = re.fullmatch(r"https://videos\.example\.com/watch/([a-z0-9]+)(?:\?part=(\d+))?", url)
        if found is None:
            return None  # not ours
        video, part = found.groups()
        return LinkCard(
            source="example", id=f"example:{video}", part=int(part) if part else None,
            part_count=12 if part else None, title=f"Example {video}", channel="Example Channel", duration_seconds=600, thumbnail_url=f"https://img.example.com/{video}.jpg",
        )
```

- `source` is the `id` of your entry in `sources` (the app half), whose `inbox` plays and
  opens it.
- **`id` must not look like a YouTube id** (11 letters, digits, `-` or `_`): start it with your
  extension's name. The inbox keeps one entry per id, so the prefix also keeps two extensions
  apart. Such a card, or one with the source `youtube`, counts as a failure.
- `part` is an episode or part number, for sources that have them. Sending another part of
  the same `id` replaces the first. `part_count` is how many there are, when you know:
  "Part 7 / 12".
- The card is stored and drawn as it is, without asking again. The picture's host has to be
  one of your `add_image_hosts`.
- It may make requests, for a short link's redirect for example. **The link comes from a
  person: request only your own source's hosts**, and check where a redirect leads before
  following it. It's called for the preview and again for the send, so cache what is slow.
- `view_count`, `published_at` and `is_live` are optional, for the phone's preview only.
- All links of a text together have 8 seconds. A resolver that raises or takes longer is
  logged (type and place only) and skipped. **It must not block**: the limit can't interrupt
  blocking code, which stops the whole server meanwhile. Synchronous code goes in
  `asyncio.to_thread`.
- **Refusing**: raise `NotAVideoError` for a page of yours that isn't a video (a channel, a
  list), and `LinkRefusedError(source, code, message, words=…)` for a video that can't be sent for a
  reason of your own. `message` is a sentence in English, `words` the same sentence in other
  languages, by their two letters (`zh`, `es`, `ja`, `ko`, `de`): the Telegram bot answers with
  the one in the sender's language ([telegram.md](telegram.md)), else with the message. The phone
  shows your app half's words for the code (`inbox.refusal`); without any, the server half's.
  Both are final: the Send button is off. A video found
  through another link of the text, or by another extension, still wins.
- **Resuming**: the app asks for the resume point each time it reads the inbox, so the car
  goes on from where the profile stopped last, wherever that was:

  ```python
  def resume_point(session: Session, profile_id: int, card_id: str, part: int | None) -> float | None:
      row = session.get(ExampleWatched, (profile_id, card_id.removeprefix("example:")))
      return row.position_seconds if row else None
  ```

  In seconds; `None` (also for a video watched to the end) starts at the beginning. It's called for
  every video of yours in the inbox, on the event loop: a quick look at the database, no
  network. One that raises is logged (type and place only), and the video starts at the beginning.

## The app and player half

A TypeScript module that exports four lists (`src/extensions/types.ts` has the types):

```ts
// index.ts
import type { ExtensionModule, InboxVideo } from '@/extensions/types'
import type { Lang } from '@/player/i18n'

// The link resolver's ids are "example:<item>".
const itemOf = (v: InboxVideo) => v.id.replace(/^example:/, '')

// Words for what the server half refuses.
type Words = Record<string, { en: string } & Partial<Record<Lang, string>>>
const REFUSALS: Words = { members_only: { en: 'That video is for members of Example Videos.', zh: '这个视频仅限 Example Videos 会员观看。' } }
const BLOCKED: Words = { example_blocked: { en: 'Example Videos is resting. Try again in a minute.', zh: 'Example Videos 正在休息，请一分钟后再试。' } }
const words = (table: Words, code: string, lang: Lang) => table[code]?.[lang] ?? table[code]?.en

export const sources: ExtensionModule['sources'] = [
  {
    id: 'example', label: 'Example Videos', homePath: '/example',
    inbox: { play: (v) => `/play?example=${itemOf(v)}`, open: () => '/example', refusal: (code, lang) => words(REFUSALS, code, lang) },
  },
]
export const routes: ExtensionModule['routes'] = [{ match: (path) => path === '/example', load: () => import('./home-screen') }]
export const settingsCards: ExtensionModule['settingsCards'] = [{ id: 'example', load: () => import('./settings-card') }]
export const playerSources: ExtensionModule['playerSources'] = [
  { param: 'example', server: 'Example Videos', blocked: (reason, lang) => words(BLOCKED, reason, lang), load: () => import('./player-source') },
]
```

- **`sources`**: the source switch on the home screen: every source's name side by side,
  YouTube first, one tap to change. It only shows once there is a second source, and the app
  opens on the source picked last in this browser. Keep `label` short: in a
  narrow bar it breaks into two lines.
  `inbox` is for its videos sent from a phone: `play` gives the player's address (the app adds
  the way back, and `t` = the resume point unless the address has one), `open` a page of the app.
  `refusal` words your own refusals by their code; without it the phone takes the server half's
  `words`, and without those it says "This can't be sent to the car." Without `inbox` the car doesn't show its videos. The phone's install tip
  names every source that has one.
- **Your home screen** goes in `<HomePage chips={…} actions={…}>`, as YouTube's does: the page's
  frame and its bar with the app's name, the source switch, your chips, your actions (a way
  into search, say; none is fine) and Settings. It's one row in the car and two on a phone,
  and the switch stays in the same place from source to source. A bar of your own would make
  it jump. Don't put padding around it.
  `chips` is `<SectionChips sections={[{ id, label }]} />`: one per section, by its element's
  `id`. A tap scrolls there, and the one in view is highlighted. The tap sets the section's own
  `scroll-margin-top`, over yours, so that it stops just below the bar.
- **`routes`**: a path of the app and its screen, a component as the default export, given
  `path` and `params`. The app's own paths win, and `/` stays YouTube's.
- **`settingsCards`**: cards after the app's own in Settings. Each appears once it has loaded; the
  rest of the screen doesn't wait for it.
- **`playerSources`**: `/play?example=<id>&t=<seconds>&back=/example` plays with the
  `PlaybackSource` that your module's default export makes. Check the id: it comes from the
  address. `blocked` words your own `*_blocked` reasons, from the stream or from an
  `HttpError(503, message, reason)` while the source loads; without words it's "Example Videos
  blocked the server for a moment. Try again in a minute." The link to `/play` is a plain `<a>`, because the player is a page of its own.

- **What plays next**: a `PlaybackSource` with `upNext` offers its next video at the end
  ("Up next", with a countdown), and as a button when the stream fails:

  ```ts
  upNext: async () => {
    if (item !== 'first') return null // nothing after it
    const q = new URLSearchParams({ example: 'second', back: params.get('back') ?? '/example' })
    return {
      title: 'The Second Example',
      href: `/play?${q}`,
      prepare: () => warmUp('second'), // optional: whatever makes that one start faster
    }
  },
  ```

  Give the address its way back, and `t` to resume. It has to be in this app: any other is
  ignored, as if there were no next video.

  A video that can't even be loaded (your default export throws, for an episode that has to be
  paid for, say) has no `PlaybackSource` to ask. Export a function `upNext` from
  `player-source.ts` too, and the error page offers "Play the next one", as YouTube's does. It
  never skips by itself. The `PlaybackSource` can use the same one:

  ```ts
  export const upNext: NextAfter = async (item, params) => … // { title, href }, or null
  // in the PlaybackSource:
  upNext: () => upNext(item, params),
  ```

  With **"Play next at once"** on (a switch in the player's settings sheet, off by default), the
  next video starts without the countdown. `upNext` is then asked some 20 s before the end, and
  `prepare` called once with its answer, to have your server look that video up and keep the
  result. Nothing waits for `prepare`, and it may fail. So `upNext` must give the same answer a
  little before the end as at the end. Your `report('stopped')` gets `{ leaving: true }` when the
  next one starts straight away: send it in a way that outlives the page (`sendBeacon`).

- **An overlay over the picture**: a `PlaybackSource` with `overlay` draws something of its own
  there, comments going by for example. The page adds its switch to the settings sheet, off until
  the viewer turns it on, and gives it a box, the clock and the viewer's choices. The example's
  `overlay.ts` lets a few words drift across.

  ```ts
  import type { Overlay } from '@/player/overlay'

  export const overlay: Overlay = {
    key: 'example:words', // where the browser remembers it: start it with your extension's name
    label: { en: 'Drifting words', zh: '飘动的文字' }, // or one text for all languages
    options: [
      { id: 'size', label: 'Size', initial: 'medium', choices: [{ value: 'small', label: 'Small' }, …] },
    ],
    start(stage) {
      // stage.el, .band(), .values(), .time(), .playing(), .controls(), .lang, .timers
      return {
        tick: (time) => draw(time), // before each frame, while the clock runs
        seek: (time) => draw(time), // also while paused, when there is no tick
        resize: ({ width, height }) => layOut(width, height),
        changed: (values) => restyle(values.size),
        stop: () => socket.close(),
      }
    },
  }
  ```

  - **`options`** are rows in the sheet while the switch is on: the name on the left, up to three
    choices beside it (four if they're very short). Keep the names to a word or two.
  - **The box** (`stage.el`) is the free part of the picture: below the top bar, above the middle
    buttons, never in the black bars, and cut off at its edges. It lets taps through. It has the
    same place whether the controls show or not (`controls` tells you when they come and go). It
    changes with the window, the picture's size, or when many rows of captions reach up into it
    (then it stays that much smaller, until other captions are picked or they're turned off). `height` is 0 while there's no room.
  - **The clock** is the video's: `play` and `pause` say when it runs and stands (paused, waiting for
    data, the end), `seek` when it jumped, `ended` at the end. A jump back in time comes only as `seek`. Work out what to draw from the time
    you're given, not from a clock of your own, and it's right after every pause and jump. A CSS
    animation runs on by itself: pause it in `pause`.
  - **`start`** is called when the switch is on and the first picture is there, and again after the
    switch was off or the browser brought the page back. It always comes before the first `play`:
    `playing()` is false in it. **`stop`** ends it: the switch, the way
    back, the next video, the page going away. Timers from `stage.timers` stop by themselves and
    the box is emptied; close and remove everything else.
  - **It's drawn in a car's browser, next to the video's decoding**: keep `tick` short, move things
    with `transform` only, and don't measure the page in it. Ask your server ahead of time, not in
    `tick`.
  - **If it throws**, also in a timer from `stage.timers`, it's removed and the video plays on. It
    starts again when the viewer switches it off and on, when the browser brings the page back, or
    with the next page. Errors in your own promises and listeners can't be caught here: handle
    them yourself.

- **The list it was played from**: a `PlaybackSource` with `listEnd` offers, at the end, what
  YouTube's player does for the viewer's own playlists: "Remove from Example folder & play next",
  or "✓ Removed from Example folder (watched)" with Undo when it went by itself. With a next video it's
  part of "Up next"; after the last one it shows alone.

  ```ts
  // Your links to the player say it's from the list: /play?example=first&from=list
  listEnd: fromList
    ? {
        videoTitle: 'The First Example',
        offerRemove: true, // the viewer may remove from it, and it doesn't go by itself
        title: () => 'Example folder', // undefined while it isn't known: "the playlist"
        remove: () => removeFromList(item), // { id, auto: false }
        removed: () => removedJustNow(item), // { id, auto: true }, or null
        undo: (id) => putBack(id),
        refusal: (reason) => words(REFUSALS, reason, detectLang()),
        words: { theList: 'the folder', changeFailed: '…', undoLost: '…' }, // if it isn't a playlist
      }
    : undefined,
  ```

  `removed` is asked once your `report('stopped')` has settled, so return a promise there if
  watching to the end is what removes it. Throw the player's `HttpError` with a reason when nothing
  changed: `refusal` words it, and without words it's "Couldn't change the playlist. Try again
  later." When no answer comes (any other error, a 408, or a 5xx without a reason), the page says
  that the video may have been removed, or may be back, and the button stays. **So both `remove`
  and `undo` must be safe to ask twice**, and a second `remove` still answers what `undo` can use.

  `videoTitle` and `offerRemove` are read once, when the player starts; `title()` is asked anew
  each time. `words` has your own texts for where the player says "playlist": `theList` (the list while
  its name isn't known), `privateList` (its name is null), `changeFailed` and `undoLost`; one you
  leave out is the player's.

  With "Play next at once" there is no card to show this on. Add `listEndFor` and it's shown for
  8 s on the next video's page, "Remove from Example folder" or the notice with Undo. It gets the
  video that ended (`id`, `videoTitle`, `offerRemove` and the list's `title`) and returns a `listEnd`
  about that one:

  ```ts
  listEndFor: fromList ? ({ id, videoTitle }) => listEndOfVideo(id, videoTitle) : undefined,
  ```

  Without it, the card with its countdown stays wherever `listEnd` has something to say.

  Add `listTitle` to a removal when the video went from another list than the one it was
  played from (a watched video can go from every list that holds it): the page then names that one.

Both the app and the player load `index.ts`. Keep it to these lists, with everything else
behind `load`. **The player must not get React**: `player-source.ts` imports nothing from
React or the screens.

- **Several extensions**: one module that joins their lists.
- **Text**: bring your own table. In screens, `useT().lang` is the app's language; in the
  player, `detectLang()`. The app's own tables aren't for extensions.
- **API types**: with your package installed, `python -m app.scripts.export_openapi` prints
  the whole API with your routes in it; `openapi-typescript` makes the types.
- **Colors** come from the app's theme tokens, and touch targets are at least 48 px: it's
  used in a car.

`BSF_EXTENSIONS` names the module, as an absolute path, for `npm run dev`, `npm run build`
and the tests. The folder can be anywhere; `@/…`, React, TanStack Query and Lucide come from
the app. The app's build doesn't type-check it.

### Removing videos from a list

`@/components/removal` is what YouTube's playlist page uses, for a list of yours that the viewer
can change. You bring the operations and the words for your reasons; the choosing, the
question, the results and Undo are the same for every source. The example's `list.ts` and
`list-screen.tsx` use all of it, on a made-up list.

```tsx
const several = useRemoveSeveral({
  list,      // { videos, finished }: finished = the ids watched to the end, most recent first
  change,    // (update) => setQueryData(key, (now) => now && update(now))
  remove,    // (ids) => Promise<{ results, stopped? }>
  undo,      // (the last answer) => the same kind of answer
  progress,  // optional: () => Promise<{ done, total } | null>
  reread,    // () => invalidateQueries(…)
})
```

- **`RemoveSeveralButtons`** ("Select", "Remove watched (N)"), a **`SelectRow`** per video while
  `several.selecting`, and **`RemoveSeveralPanel`** (the question, the bar and the notice at the
  bottom of the screen). Put the panel last on the page: it leaves room there for as much as it
  covers, so the page needs no padding for it.
- **What it returns**: your screen uses `selecting`, `chosen`, `watched`, `running` (not null: rows
  are disabled) and `toggle`. The rest is for the buttons and the panel only, and can change.
- **At most 50 at once** (`MAX_BATCH`); the page says how many are left for another time.
- **One result per video asked for**: `removed`, `already_gone` (counts as removed, but Undo
  doesn't bring it back), `failed` with a `reason`, or `not_tried` when `stopped` says what ended
  the batch early. Undo answers `restored` or `failed`. When nothing at all was removed, throw
  (an `ApiError` with a reason).
- **The page changes by the results**, through `change`. It isn't read again, because a source can
  still answer with the old list. Undo stays until the next batch or until the page is left.
- **Undo** gets what `remove` answered. When only some came back, a second Undo gets what the
  first Undo answered (`restored` and `failed`), not the removal's results. So put an id of yours
  in **both** answers, keep what the batch removed under it on your server, and answer for the
  whole batch each time: a video that is back already is `restored`. If you note each video's
  position as it goes, put the last removed back first: only that order gets them all in place.
- **Both must be safe to receive twice**: a browser can send a POST again when a connection drops.
  A video the first request removed is `already_gone`, one that is back is `restored`, and
  nothing is put back twice.
- **`progress`** is asked once a second ("Removing 3/10…"). A source that removes them in one
  call leaves it out: the page says "Removing 10…".
- **When no answer comes** (the connection dropped, a proxy's timeout, or a 5xx without a reason),
  the page says so and offers no Undo. With `progress`, it's asked on until it's `null`, then the
  list is read again; without, the list is read again at once. So give a refusal of yours a reason.
- **`reasons`**: `{ [code]: { text, short, settings?, overForToday? } }` in the viewer's language.
  `text` is a sentence for when nothing changed, `short` goes in "3 couldn't be removed (…)",
  `settings` is a page of the app that helps, and with `overForToday` a stopped Undo isn't
  offered again. A code without words is said as "reason unknown". `errorText` gives the sentence
  for a message of your own.
- **`RemoveOne`**: "Remove from <list>" on a video's page, asked once, with Undo for 5 seconds.
  When no answer comes (as above), it says the video may have been removed, or may be back, calls
  your `reread`, and doesn't offer that Undo again. "Remove from <list>" is offered again, so
  **a second `remove` of a video that is already gone must answer something whose `undo` still
  puts it back in its old place**: the first removal's own record, not a new one that doesn't
  know the place.
- **`words`** (`ListWords`): your own texts when your list isn't a playlist, for
  `RemoveSeveralPanel`, `RemoveOne` and `RemoveAfterPlaySwitch`. Whole texts from your own table,
  not just the noun, because the word changes with the sentence in some languages. One you leave
  out is the app's, with "playlist":

  ```ts
  const words = {
    removeSelected: 'Remove from folder ({n})', // the button: keep it short
    restored: 'Back in the folder: {n}',
    changeFailed: "Couldn't change the folder: {message}",
    undoLost: 'No answer came from the server: the video may be back in the folder.',
  }
  ```

  `errorText` takes it as its fourth argument.
- **`RemoveAfterPlaySwitch`**: the "Remove videos after watching" switch. What it does is up to your
  server half.

### The privacy page

`/privacy` tells people what this server stores, sends and asks for. **An extension that
stores, sends or asks for anything new must have a section there, and a change to any of that
must update the section**, or the page is untrue. Say what is stored, who gets what, how long
it's kept and how to delete it.

The sections are in a file of their own, **`privacy.ts` next to the module `BSF_EXTENSIONS`
names**. `index.ts` doesn't import it: the build reads it, and the text stays out of the app's
JavaScript.

```ts
// privacy.ts
import type { PrivacySection } from '@/extensions/types'

export const privacySections: PrivacySection[] = [
  {
    id: 'example',
    updated: '2026-12-24',
    en: {
      heading: 'Example Videos',
      body: [
        'When you watch Example Videos, this server stores:',
        ['which of its videos you watched, and when;', 'where you stopped in each.'],
        'example.com gets this server’s address and which video is asked for, not who asked. What is stored here is kept until your profile is removed. Questions: @@CONTACT_EN@@',
      ],
    },
    zh: { heading: 'Example Videos', body: [/* the same in Chinese */] },
  },
]
```

- **Both languages are required.** In `body`, a string is a paragraph and a list of strings a
  bulleted list. It's plain text: HTML in it shows as written, and there are no links.
- **`updated`** is the day the text last changed. The page's "last updated" shows the latest
  date it has, its own or a section's.
- **It's built in**: `npm run build` writes the sections into `privacy.html`, in both
  languages, right after what BackseatFin itself stores. They're there without JavaScript and
  without the server. A section with something missing stops the build.
- **The operator**: `@@OPERATOR_EN@@`, `@@OPERATOR_ZH@@`, `@@CONTACT_EN@@` and `@@CONTACT_ZH@@`
  work in the text as on the rest of the page: the web image fills in `BSF_OPERATOR_NAME` and
  `BSF_OPERATOR_CONTACT` at each start. Any other `@@…@@` stops the build.
- **Without a `privacy.ts`** the build says that the extension has no privacy section. One that
  really adds nothing exports an empty list.
- **Several extensions**: one `privacy.ts` that joins their lists, like the module.
- It runs in Node, not in a browser: import types and other text only.

## Images

The server image, with the package installed:

```dockerfile
FROM ghcr.io/jiaton/backseatfin-server:<version>
COPY server /opt/backseatfin-example
RUN pip install --no-cache-dir /opt/backseatfin-example
```

The published web image holds only built files, so build them from the same version's source
and put them in place of its own:

```dockerfile
FROM node:22-alpine AS build
ADD https://github.com/jiaton/backseatfin.git#v<version>:frontend /app
WORKDIR /app
RUN npm ci
COPY web /extension
RUN BSF_EXTENSIONS=/extension/index.ts npm run build

FROM ghcr.io/jiaton/backseatfin-web:<version>
RUN rm -rf /usr/share/nginx/html/*
COPY --from=build /app/dist /usr/share/nginx/html
# The privacy and terms pages are filled in from here at each start.
RUN mv /usr/share/nginx/html/privacy.html /usr/share/nginx/html/terms.html /usr/share/nginx/legal-src/
```

Use the same version for both images, and build both again for each BackseatFin release.
The log says `extension example 0.1.0 loaded` at startup.

## What stays stable

Import only these. A change to them is in the release notes.

- **Server**: `app.extensions`, `app.auth.deps`, `app.core.db`, `app.core.secrets`,
  `app.core.types`, `app.core.image_hosts`, `app.core.watched` (`is_finished(position, duration)`:
  whether a video counts as watched, as for YouTube's), `app.inbox.ports`, `app.stream.ports`,
  `app.stream.choice`.
- **App**: `@/extensions/types`, `@/components/home-page` (`HomePage`),
  `@/components/section-chips` (`SectionChips`, `Section`), `@/components/source-switch`,
  `@/components/removal`, `@/components/settings-button`, `@/components/ui/*`, `@/lib/i18n` (`useT`),
  `@/lib/router`, `@/lib/api/client` (`ApiError`, `unwrap`, `API_PREFIX`). Throw its
  `ApiError` for a failed request (`unwrap` does): at a 401 the app checks whether it's still
  signed in.
- **Player**: `@/player/source`, `@/player/engines/types`, `@/player/net`,
  `@/player/quality`, `@/player/i18n` (`detectLang`, `Lang`), `@/player/api` (`HttpError`),
  `@/player/list-end` (the types `ListEnd`, `ListRemoval`, `ListEndWords` and `EndedVideo`),
  `@/player/overlay` (the types `Overlay`, `OverlayStage`, `OverlayRun`, `OverlayOption`,
  `OverlayValues`, `OverlayBand` and `OverlayText`).

Everything else can change in any release.

## What BackseatFin guarantees

- An extension whose `register` fails is skipped whole, and the server starts without it.
  The log names it with the kind of error and where it happened, never the error's text.
  The same goes for tables that can't be created (a foreign key to a table that isn't
  there, a relationship to an unknown class). None of its tables are created.
- Extensions can't replace the app's routes (same path and method), sources or screens.
- A failing refresh step is logged, also without the error's text; the app's own work and the other steps go on.
- A profile being removed is signed out first, then the `on_profile_removed` hooks run, each
  committed by itself. It's removed only when every one succeeded. After a failure (or 20
  seconds, 40 for all) the profile stays, signed out, and the owner can remove it again, because profile
  ids are used again and rows left behind would be the next friend's. Then all hooks run
  again, also those that succeeded.
- Streams of an extension's source go through the same limit as all others
  (`MAX_CONCURRENT_STREAMS`).
- In the browser there is no such safety net: a screen or card that throws takes the page
  with it.
