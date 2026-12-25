import { HttpError } from './api'
import type { Translate } from './i18n'
import { isLost, type ListEnd, type ListRemoval } from './list-end'
import { removeErrorKey } from './own-playlist'
import { createTimers } from './timers'

/** After a video ends: "Up next: <title>" with a countdown, Play now and Cancel. Big
 * buttons (the car's touchscreen); playing happens when the countdown runs out.
 * From a list the viewer can change (`end`), under a divider: what went by itself
 * ("✓ Removed from … (watched)", Undo), or "Remove from … & play next". The last video
 * of a list has no Up next: then the same part shows alone (showEnd), when there's
 * anything to say. */
export const UP_NEXT_S = 8

/** `end` and the promise that settles once the last progress report is in (asking for
 * the removal before that would miss it). */
export type EndInfo = { list: ListEnd; reported: Promise<unknown> }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const e = document.createElement(tag)
  e.className = className
  if (text != null) e.textContent = text
  return e
}

/** The removal part. `next`: play the next video (Up next), else none (the list's end).
 * `stop`: the viewer acted, so stop counting down. Resolves to whether it shows anything. */
function removalPart(t: Translate, { list, reported }: EndInfo, into: HTMLElement, stop: () => void, next?: () => void): Promise<boolean> {
  const name = () => list.title() ?? t(list.title() === null ? 'privatePlaylist' : 'thePlaylist')
  // YouTube: only followed playlists have the switch, so one it names null is a private one.
  const removedFrom = (r: ListRemoval) => r.playlist_title ?? (r.auto && r.playlist_title === null ? t('privatePlaylist') : name())
  const message = el('p', 'cm-upnext-error')
  message.setAttribute('role', 'alert')
  message.hidden = true
  const say = (text: string) => {
    message.textContent = text
    message.hidden = false
  }
  /** A source without words of its own is YouTube: Google's reasons. */
  const why = (e: unknown) =>
    list.refusal ? (e instanceof HttpError && e.reason && list.refusal(e.reason)) || t('rmFailed') : t(removeErrorKey(e))

  const showRemoved = (id: ListRemoval['id'], playlist: string, auto: boolean) => {
    const note = el('p', 'cm-upnext-note')
    const text = el('span', '', t(auto ? 'removedWatched' : 'removedFrom', { playlist }))
    const undo = el('button', 'cm-button', t('undo'))
    undo.addEventListener('click', () => {
      stop()
      message.hidden = true
      undo.disabled = true
      list.undo(id).then(
        () => {
          text.textContent = t('putBack', { playlist })
          undo.remove()
        },
        (e) => {
          undo.disabled = false
          if (!isLost(e)) return say(why(e))
          // It may be back already: no second Undo, but it can be removed (again).
          if (list.offerRemove) offer()
          else into.replaceChildren(message)
          say(t('undoLost'))
        },
      )
    })
    note.append(text, undo)
    into.replaceChildren(note, message)
  }

  const offer = () => {
    const done = el('p', 'cm-upnext-done', t('doneWith', { title: list.videoTitle }))
    const button = el('button', 'cm-button cm-wide', t(next ? 'removeAndNext' : 'removeFromList', { playlist: name() }))
    button.addEventListener('click', () => {
      stop()
      message.hidden = true
      button.disabled = true
      list.remove().then(
        (r) => (next ? next() : showRemoved(r.id, removedFrom(r), false)),
        (e) => {
          button.disabled = false
          say(isLost(e) ? t('removeLost') : why(e))
        },
      )
    })
    into.replaceChildren(done, button, message)
  }

  return reported
    .catch(() => {})
    .then(() => list.removed())
    .catch(() => null)
    .then((removal) => {
      if (removal) {
        showRemoved(removal.id, removedFrom(removal), removal.auto)
        return true
      }
      if (!list.offerRemove) return false
      offer()
      return true
    })
}

export function createUpNext(timers = createTimers()) {
  const root = el('div', 'cm-upnext')
  root.setAttribute('role', 'dialog')
  root.hidden = true
  let stopCount = () => {}
  let shown = 0 // which show() the async parts belong to

  function cancel() {
    stopCount()
    shown += 1
    root.hidden = true
    root.replaceChildren()
  }

  /** The removal part under a divider, filled in when known. */
  function appendEnd(t: Translate, end: EndInfo, stop: () => void, next?: () => void): Promise<boolean> {
    const mine = shown
    const sep = el('div', 'cm-upnext-sep')
    const part = el('div', 'cm-upnext-part')
    sep.hidden = true
    root.append(sep, part)
    return removalPart(t, end, part, stop, next).then((any) => {
      if (mine !== shown) return false
      sep.hidden = !any
      return any
    })
  }

  function show(t: Translate, title: string, play: () => void, end?: EndInfo) {
    cancel()
    let left = UP_NEXT_S
    const heading = el('p', 'cm-upnext-label')
    const name = el('p', 'cm-upnext-title', title)
    const now = el('button', 'cm-button cm-primary', t('playNow'))
    now.addEventListener('click', () => {
      cancel()
      play()
    })
    const stop = el('button', 'cm-button', t('cancel'))
    stop.addEventListener('click', cancel)
    const row = el('div', 'cm-row')
    row.append(now, stop)
    const render = () => (heading.textContent = t('upNext', { s: left }))
    render()
    root.append(heading, name, row)
    root.hidden = false
    // Acting on the playlist stops the countdown (Play now still plays).
    const hold = () => {
      stopCount()
      heading.textContent = t('upNextHeld')
    }
    if (end) {
      void appendEnd(t, end, hold, () => {
        cancel()
        play()
      })
    }
    stopCount = timers.every(1000, () => {
      left -= 1
      if (left <= 0) {
        cancel()
        play()
      } else render()
    })
  }

  /** The last video of a list: no Up next, only the removal part (when there's any). */
  function showEnd(t: Translate, end: EndInfo) {
    cancel()
    const heading = el('p', 'cm-upnext-label', t('listEnd'))
    const close = el('button', 'cm-button', t('close'))
    close.addEventListener('click', cancel)
    const row = el('div', 'cm-row')
    row.append(close)
    root.append(heading)
    return appendEnd(t, end, () => {}).then((any) => {
      if (!any) return
      root.append(row)
      root.hidden = false
    })
  }

  return { el: root, show, showEnd, cancel }
}

type NextVideo = { title: string; play(): void }

/** A video of a list that won't play: offer the one after it, on a tap only (the viewer
 * decides; nothing skips by itself). Nothing is shown at the list's end. */
export function offerNext(into: HTMLElement, t: Translate, upNext: () => Promise<NextVideo | null>, stop = () => {}) {
  into.querySelector('.cm-next')?.remove()
  return upNext().then(
    (next) => {
      if (!next) return
      const button = document.createElement('button')
      button.className = 'cm-button cm-primary cm-next'
      button.textContent = t('playNextOne', { title: next.title })
      button.addEventListener('click', () => {
        stop()
        next.play()
      })
      into.append(button)
    },
    () => {},
  )
}
