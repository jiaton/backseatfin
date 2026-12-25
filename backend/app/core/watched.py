"""When a video counts as watched: the same for every source, extensions included
(docs/extensions.md)."""

# Within this many seconds of the end a video counts as watched (credits, end screens),
# but no earlier than its last tenth: a clip of 30 s would else be watched as it starts.
FINISHED_TAIL_S = 30
FINISHED_TAIL_SHARE = 0.1


def is_finished(position: float, duration: float | None) -> bool:
    """Whether a video of `duration` seconds stopped at `position` was watched to its end.
    One without a known length never is."""
    return bool(duration) and position >= duration - min(FINISHED_TAIL_S, duration * FINISHED_TAIL_SHARE)
