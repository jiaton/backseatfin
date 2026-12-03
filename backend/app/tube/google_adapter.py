"""Google over HTTP (httpx): OAuth 2.0 and the YouTube Data API v3. The only file that
calls Google with a profile's account. Tokens travel in POST bodies and the
Authorization header only, never in a URL, and no message raised here carries one."""

import re
from collections.abc import AsyncIterator
from datetime import datetime
from urllib.parse import urlencode

import httpx

from app.tube.google_ports import (
    SCOPE,
    ForbiddenError,
    GoogleChannel,
    GoogleError,
    GoogleUnavailableError,
    InvalidGrantError,
    NotFoundError,
    OwnPlaylist,
    OwnPlaylistItem,
    PlaylistPrivacy,
    QuotaExceededError,
    RemoteItem,
    TokenGrant,
)

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
API = "https://www.googleapis.com/youtube/v3"
TIMEOUT_S = 15.0
# The most entries a list call returns, and the most ids it takes.
PAGE = 50
# Nobody picks from more playlists than this (it also ends the paging, whatever Google says).
MAX_PLAYLISTS = 500
DURATION = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")
QUOTA_REASONS = {"quotaExceeded", "dailyLimitExceeded"}
TRANSIENT_REASONS = {"rateLimitExceeded", "userRateLimitExceeded", "backendError"}


def _reason(response: httpx.Response) -> tuple[str, str]:
    """(reason, message) from Google's error body (both APIs' shapes)."""
    try:
        body = response.json()
    except ValueError:
        return "", ""
    err = body.get("error") if isinstance(body, dict) else None
    if isinstance(err, str):  # OAuth: {"error": "invalid_grant", "error_description": …}
        return err, str(body.get("error_description") or "")
    if isinstance(err, dict):  # Data API: {"error": {"errors": [{"reason": …}], "message": …}}
        errors = err.get("errors") or [{}]
        return str(errors[0].get("reason") or ""), str(err.get("message") or "")
    return "", ""


def _raise_for(response: httpx.Response, what: str) -> None:
    if response.is_success:
        return
    reason, message = _reason(response)
    text = f"{what}: {response.status_code} {reason} {message}".strip()[:300]
    code = response.status_code
    if reason == "invalid_grant":
        raise InvalidGrantError(text)
    if reason in QUOTA_REASONS:
        raise QuotaExceededError(text)
    if code == 429 or code >= 500 or reason in TRANSIENT_REASONS:
        raise GoogleUnavailableError(text)
    if code == 403:
        raise ForbiddenError(text)
    if code == 404:
        raise NotFoundError(text)
    raise GoogleError(text)


def _seconds(iso: str | None) -> int | None:
    """"PT1H2M3S" → 3723; None for a live stream ("P0D") or anything else."""
    m = DURATION.match(iso or "")
    if m is None:
        return None
    days, hours, minutes, seconds = (int(g or 0) for g in m.groups())
    return ((days * 24 + hours) * 60 + minutes) * 60 + seconds or None


def _privacy(item: dict) -> PlaylistPrivacy:
    """A status we don't know counts as private: read only with the account."""
    try:
        return PlaylistPrivacy((item.get("status") or {}).get("privacyStatus"))
    except ValueError:
        return PlaylistPrivacy.PRIVATE


def _own_playlist(item: dict) -> OwnPlaylist:
    snippet = item.get("snippet") or {}
    thumbs = snippet.get("thumbnails") or {}
    thumb = thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}
    return OwnPlaylist(
        id=item["id"], title=str(snippet.get("title") or ""), privacy=_privacy(item),
        item_count=(item.get("contentDetails") or {}).get("itemCount"), thumbnail_url=thumb.get("url"),
    )


def _own_item(item: dict) -> OwnPlaylistItem:
    snippet = item.get("snippet") or {}
    added = snippet.get("publishedAt")  # when it was added to the playlist
    return OwnPlaylistItem(
        video_id=item["contentDetails"]["videoId"], title=str(snippet.get("title") or ""),
        added_at=datetime.fromisoformat(added) if added else None,
        channel_id=snippet.get("videoOwnerChannelId"), channel_name=snippet.get("videoOwnerChannelTitle"),
    )


class HttpYouTubeAccount:
    def __init__(self, client_id: str, client_secret: str, redirect_uri: str) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._redirect_uri = redirect_uri

    def authorize_url(self, state: str, code_challenge: str) -> str:
        return f"{AUTH_URL}?" + urlencode({
            "client_id": self._client_id,
            "redirect_uri": self._redirect_uri,
            "response_type": "code",
            "scope": SCOPE,
            # A refresh token, and a new one on every connect (also a reconnect).
            "access_type": "offline",
            "prompt": "consent",
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        })

    async def _request(self, method: str, url: str, what: str, token: str | None = None, **kwargs) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
                response = await client.request(method, url, headers=headers, **kwargs)
        except httpx.HTTPError as e:
            raise GoogleUnavailableError(f"{what}: {type(e).__name__}") from None
        _raise_for(response, what)
        return response

    async def _token(self, data: dict[str, str], what: str) -> TokenGrant:
        body = (await self._request("POST", TOKEN_URL, what, data={
            "client_id": self._client_id, "client_secret": self._client_secret, **data,
        })).json()
        return TokenGrant(
            access_token=body["access_token"], expires_in=int(body.get("expires_in", 3600)),
            refresh_token=body.get("refresh_token"), scope=str(body.get("scope", "")),
        )

    async def exchange(self, code: str, code_verifier: str) -> TokenGrant:
        return await self._token({
            "grant_type": "authorization_code", "code": code, "code_verifier": code_verifier,
            "redirect_uri": self._redirect_uri,
        }, "token exchange")

    async def refresh(self, refresh_token: str) -> TokenGrant:
        return await self._token({"grant_type": "refresh_token", "refresh_token": refresh_token}, "token refresh")

    async def my_channel(self, access_token: str) -> GoogleChannel:
        body = (await self._request(
            "GET", f"{API}/channels", "channels.list", access_token, params={"part": "snippet", "mine": "true"},
        )).json()
        items = body.get("items") or []
        if not items:
            raise GoogleError("this Google account has no YouTube channel")
        return GoogleChannel(id=items[0]["id"], title=str(items[0].get("snippet", {}).get("title") or ""))

    async def playlist_owners(self, access_token: str, playlist_ids: list[str]) -> dict[str, str]:
        owners: dict[str, str] = {}
        for start in range(0, len(playlist_ids), PAGE):
            body = (await self._request(
                "GET", f"{API}/playlists", "playlists.list", access_token,
                params={"part": "snippet", "id": ",".join(playlist_ids[start:start + PAGE]), "maxResults": str(PAGE)},
            )).json()
            for item in body.get("items") or []:
                owners[item["id"]] = str(item.get("snippet", {}).get("channelId") or "")
        return owners

    async def _pages(self, path: str, access_token: str, limit: int, params: dict[str, str]) -> AsyncIterator[dict]:
        """The first `limit` entries of a paged list call (one quota unit per page)."""
        page: dict[str, str] = {}
        for _ in range(0, limit, PAGE):
            body = (await self._request(
                "GET", f"{API}/{path}", f"{path}.list", access_token, params={**params, **page, "maxResults": str(PAGE)},
            )).json()
            for item in body.get("items") or []:
                yield item
            if not body.get("nextPageToken"):
                return
            page = {"pageToken": body["nextPageToken"]}

    async def list_my_playlists(self, access_token: str) -> list[OwnPlaylist]:
        params = {"part": "snippet,status,contentDetails", "mine": "true"}
        return [_own_playlist(i) async for i in self._pages("playlists", access_token, MAX_PLAYLISTS, params)]

    async def list_playlist_items(self, access_token: str, playlist_id: str, limit: int) -> list[OwnPlaylistItem]:
        params = {"part": "snippet,contentDetails,status", "playlistId": playlist_id}
        # A private or deleted video can't be played: left out, as adapter.py: _is_video does.
        return [
            _own_item(i) async for i in self._pages("playlistItems", access_token, limit, params)
            if _privacy(i) is not PlaylistPrivacy.PRIVATE
        ]

    async def video_durations(self, access_token: str, video_ids: list[str]) -> dict[str, int | None]:
        durations: dict[str, int | None] = {}
        for start in range(0, len(video_ids), PAGE):
            body = (await self._request(
                "GET", f"{API}/videos", "videos.list", access_token,
                params={"part": "contentDetails", "id": ",".join(video_ids[start:start + PAGE]), "maxResults": str(PAGE)},
            )).json()
            for item in body.get("items") or []:
                durations[item["id"]] = _seconds((item.get("contentDetails") or {}).get("duration"))
        return durations

    async def list_items(self, access_token: str, playlist_id: str, video_id: str) -> list[RemoteItem]:
        body = (await self._request(
            "GET", f"{API}/playlistItems", "playlistItems.list", access_token,
            params={"part": "snippet", "playlistId": playlist_id, "videoId": video_id, "maxResults": "50"},
        )).json()
        return [
            RemoteItem(item_id=i["id"], video_id=video_id, position=i.get("snippet", {}).get("position"))
            for i in body.get("items") or []
        ]

    async def delete_item(self, access_token: str, item_id: str) -> None:
        await self._request("DELETE", f"{API}/playlistItems", "playlistItems.delete", access_token, params={"id": item_id})

    async def insert_item(self, access_token: str, playlist_id: str, video_id: str, position: int | None) -> str:
        snippet: dict = {"playlistId": playlist_id, "resourceId": {"kind": "youtube#video", "videoId": video_id}}
        if position is not None:
            snippet["position"] = position
        try:
            response = await self._request(
                "POST", f"{API}/playlistItems", "playlistItems.insert", access_token,
                params={"part": "snippet"}, json={"snippet": snippet},
            )
        except GoogleError as e:
            # A playlist sorted by date (not by hand) takes no position: put it back anyway.
            if position is None or "manualSortRequired" not in str(e):
                raise
            return await self.insert_item(access_token, playlist_id, video_id, None)
        return str(response.json().get("id") or "")

    async def revoke(self, token: str) -> None:
        await self._request("POST", REVOKE_URL, "revoke", data={"token": token})
