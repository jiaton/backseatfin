"""What the bot says, in the app's languages. The reasons are worded like the app's Send page
(frontend/src/features/tube/lib/strings.ts)."""

from typing import Literal, get_args

Key = Literal[
    "linked", "unlinked", "not_linked", "bad_code", "help", "sent", "too_many",
    "no_link", "not_video", "refused", "failed", "look_up_failed", "blocked",
]
KEYS: tuple[Key, ...] = get_args(Key)

TEXTS: dict[str, dict[Key, str]] = {
    "en": {
        "linked": "Connected to the profile {name}. Send me a video link and it shows up in the car. /stop disconnects this chat.",
        "unlinked": "Disconnected. Links from this chat no longer go to the car.",
        "not_linked": "This chat isn't connected to a profile. In BackseatFin, open Settings → Telegram and tap Connect.",
        "bad_code": "This link was already used or has expired. Get a new one in BackseatFin: Settings → Telegram → Connect.",
        "help": "Send me a link to a video and it shows up in the car. /stop disconnects this chat.",
        "sent": "Sent to the car: {title}",
        "too_many": "That's a lot of messages. Wait a minute, then send it again.",
        "no_link": "There's no link to a video in that.",
        "not_video": "Only a video can be sent to the car, not a channel or playlist.",
        "refused": "This can't be sent to the car: {message}",
        "failed": "Couldn't send it: {message}",
        "look_up_failed": "Couldn't look up that link. Try again.",
        "blocked": "YouTube blocked the server for a moment. Try again in a minute.",
    },
    "zh": {
        "linked": "已连接到档案“{name}”。把视频链接发给我，它就会出现在车上。发送 /stop 可断开此对话。",
        "unlinked": "已断开。此对话中的链接不会再发送到车上。",
        "not_linked": "此对话还没有连接到档案。请在 BackseatFin 中打开“设置 → Telegram”，点“连接”。",
        "bad_code": "这个链接已经用过或已过期。请在 BackseatFin 的“设置 → Telegram → 连接”中获取新的链接。",
        "help": "把视频链接发给我，它就会出现在车上。发送 /stop 可断开此对话。",
        "sent": "已发送到车上：{title}",
        "too_many": "消息太多了。请等一分钟再发。",
        "no_link": "这里面没有视频链接。",
        "not_video": "只能把视频发送到车上，不能发送频道或播放列表。",
        "refused": "无法发送到车上：{message}",
        "failed": "发送失败：{message}",
        "look_up_failed": "没能查到这个链接，请再试一次。",
        "blocked": "YouTube 暂时拦截了服务器，请一分钟后再试。",
    },
    "es": {
        "linked": "Conectado al perfil {name}. Envíame el enlace de un vídeo y aparecerá en el coche. /stop desconecta este chat.",
        "unlinked": "Desconectado. Los enlaces de este chat ya no van al coche.",
        "not_linked": "Este chat no está conectado a ningún perfil. En BackseatFin, abre Ajustes → Telegram y toca Conectar.",
        "bad_code": "Este enlace ya se usó o ha caducado. Consigue otro en BackseatFin: Ajustes → Telegram → Conectar.",
        "help": "Envíame el enlace de un vídeo y aparecerá en el coche. /stop desconecta este chat.",
        "sent": "Enviado al coche: {title}",
        "too_many": "Son muchos mensajes. Espera un minuto y vuelve a enviarlo.",
        "no_link": "Ahí no hay ningún enlace a un vídeo.",
        "not_video": "Solo se puede enviar un vídeo al coche, no un canal ni una lista.",
        "refused": "Esto no se puede enviar al coche: {message}",
        "failed": "No se pudo enviar: {message}",
        "look_up_failed": "No se pudo consultar ese enlace. Inténtalo de nuevo.",
        "blocked": "YouTube ha bloqueado el servidor por un momento. Inténtalo de nuevo en un minuto.",
    },
    "ja": {
        "linked": "プロフィール「{name}」に接続しました。動画のリンクを送ると、車に表示されます。/stop でこのチャットの接続を解除します。",
        "unlinked": "接続を解除しました。このチャットのリンクは車に送られなくなります。",
        "not_linked": "このチャットはプロフィールに接続されていません。BackseatFin の「設定 → Telegram」で「接続」をタップしてください。",
        "bad_code": "このリンクは使用済みか、期限切れです。BackseatFin の「設定 → Telegram → 接続」で新しいリンクを取得してください。",
        "help": "動画のリンクを送ると、車に表示されます。/stop でこのチャットの接続を解除します。",
        "sent": "車に送りました：{title}",
        "too_many": "メッセージが多すぎます。1 分ほど待ってから、もう一度送ってください。",
        "no_link": "動画のリンクが含まれていません。",
        "not_video": "車に送れるのは動画だけです。チャンネルや再生リストは送れません。",
        "refused": "これは車に送れません：{message}",
        "failed": "送れませんでした：{message}",
        "look_up_failed": "そのリンクを確認できませんでした。もう一度お試しください。",
        "blocked": "YouTube がサーバーを一時的にブロックしました。1 分ほどしてからもう一度お試しください。",
    },
    "ko": {
        "linked": "프로필 {name}에 연결했습니다. 동영상 링크를 보내면 차에 표시됩니다. /stop을 보내면 이 채팅의 연결이 해제됩니다.",
        "unlinked": "연결을 해제했습니다. 이 채팅의 링크는 더 이상 차로 보내지지 않습니다.",
        "not_linked": "이 채팅은 프로필에 연결되어 있지 않습니다. BackseatFin의 설정 → Telegram에서 연결을 누르세요.",
        "bad_code": "이미 사용했거나 만료된 링크입니다. BackseatFin의 설정 → Telegram → 연결에서 새 링크를 받으세요.",
        "help": "동영상 링크를 보내면 차에 표시됩니다. /stop을 보내면 이 채팅의 연결이 해제됩니다.",
        "sent": "차로 보냈습니다: {title}",
        "too_many": "메시지가 너무 많습니다. 1분 뒤에 다시 보내세요.",
        "no_link": "동영상 링크가 없습니다.",
        "not_video": "차로는 동영상만 보낼 수 있습니다. 채널이나 재생목록은 보낼 수 없습니다.",
        "refused": "차로 보낼 수 없습니다: {message}",
        "failed": "보내지 못했습니다: {message}",
        "look_up_failed": "링크를 확인하지 못했습니다. 다시 시도하세요.",
        "blocked": "YouTube가 서버를 잠시 차단했습니다. 1분 후에 다시 시도해 주세요.",
    },
    "de": {
        "linked": "Mit dem Profil {name} verbunden. Schick mir einen Video-Link, und er erscheint im Auto. /stop trennt diesen Chat.",
        "unlinked": "Getrennt. Links aus diesem Chat gehen nicht mehr ans Auto.",
        "not_linked": "Dieser Chat ist mit keinem Profil verbunden. Öffne in BackseatFin Einstellungen → Telegram und tippe auf Verbinden.",
        "bad_code": "Dieser Link wurde schon benutzt oder ist abgelaufen. Hol dir einen neuen in BackseatFin: Einstellungen → Telegram → Verbinden.",
        "help": "Schick mir einen Link zu einem Video, und es erscheint im Auto. /stop trennt diesen Chat.",
        "sent": "Ans Auto gesendet: {title}",
        "too_many": "Das sind viele Nachrichten. Warte eine Minute und schick es dann noch einmal.",
        "no_link": "Da ist kein Link zu einem Video drin.",
        "not_video": "Nur ein Video kann ans Auto gesendet werden, kein Kanal und keine Playlist.",
        "refused": "Das kann nicht ans Auto gesendet werden: {message}",
        "failed": "Senden fehlgeschlagen: {message}",
        "look_up_failed": "Der Link konnte nicht abgerufen werden. Versuch es noch einmal.",
        "blocked": "YouTube hat den Server kurz blockiert. Versuch es in einer Minute noch einmal.",
    },
}


def say(language: str | None, key: Key, **values: str) -> str:
    """In the sender's language ("zh-hans" → "zh"), else in English."""
    table = TEXTS.get((language or "").lower().split("-")[0], TEXTS["en"])
    return table[key].format(**values)
