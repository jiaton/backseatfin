import type { components } from '@/lib/api/schema'

type S = components['schemas']

export type VideoCard = S['TubeVideoCardOut']
export type ChannelCard = S['TubeChannelCardOut']
export type PlaylistCard = S['TubePlaylistCardOut']
export type Home = S['TubeHomeOut']
export type SearchResults = S['TubeSearchOut']
export type VideoPage = S['TubeVideoOut']
export type ChannelPage = S['TubeChannelOut']
export type PlaylistPage = S['TubePlaylistOut']
export type Chapter = S['TubeChapterOut']
export type SearchKind = S['SearchKind']
export type LinkTarget = S['TubeLinkOut']
export type PlaylistShelf = S['TubePlaylistShelfOut']
export type Following = S['TubeFollowingOut']
export type InboxItem = S['TubeInboxItemOut']
export type Inbox = S['TubeInboxOut']
export type FollowedPlaylist = S['TubeFollowedPlaylistOut']
export type Removal = S['TubeRemovalOut']
/** Several videos removed at once, or put back. */
export type Batch = S['TubeBatchOut']
export type BatchProgress = S['TubeBatchProgressOut']
/** One of the Google account's own playlists (the picker). */
export type OwnPlaylist = S['GooglePlaylistOut']
export type PlaylistPrivacy = S['PlaylistPrivacy']
export type NeedsGoogle = S['NeedsGoogle']
/** The profile's Google account, as Settings passes it down (null: not known yet). */
export type GoogleStatus = S['GoogleStatusOut']
export type GoogleReason = S['GoogleErrorDetail']['reason']
