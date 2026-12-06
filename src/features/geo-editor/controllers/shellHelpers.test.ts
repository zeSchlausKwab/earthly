import { describe, expect, test } from 'bun:test'
import {
	computeMobileMapEditing,
	DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY,
	readDesktopMarginCollapsed,
	resolveAtlasPolicyLabel,
	resolveRouteThreadDescriptor,
	writeDesktopMarginCollapsed,
} from './shellHelpers'

describe('shellHelpers', () => {
	test('readDesktopMarginCollapsed and writeDesktopMarginCollapsed persist state and tolerate errors', () => {
		const store = new Map<string, string>()
		const storage = {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => {
				store.set(key, value)
			},
		}

		expect(readDesktopMarginCollapsed(storage)).toBe(false)
		writeDesktopMarginCollapsed(true, storage)
		expect(store.get(DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY)).toBe('1')
		expect(readDesktopMarginCollapsed(storage)).toBe(true)
		writeDesktopMarginCollapsed(false, storage)
		expect(store.get(DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY)).toBe('0')
		expect(readDesktopMarginCollapsed(storage)).toBe(false)

		const brokenStorage = {
			getItem: () => {
				throw new Error('blocked')
			},
			setItem: () => {
				throw new Error('blocked')
			},
		}
		expect(readDesktopMarginCollapsed(brokenStorage)).toBe(false)
		expect(() => writeDesktopMarginCollapsed(true, brokenStorage)).not.toThrow()
	})

	test('resolveRouteThreadDescriptor derives ask, draft, object, and story-draft threads', () => {
		const ask = resolveRouteThreadDescriptor({
			route: { sidebarView: 'chat', tab: 'details', focusType: 'none', naddr: undefined },
			draftThreadWorkspaceId: null,
			retainedStoryDraftKey: null,
			currentUserPubkey: null,
		})
		expect(ask).toMatchObject({
			routedAskOpen: true,
			routeThreadKey: 'ask',
			routeThreadTitle: 'Ask Earthly',
			readOnly: true,
			canEnsureAuthoringTarget: false,
		})

		const draft = resolveRouteThreadDescriptor({
			route: { sidebarView: 'edit', tab: 'thread', focusType: 'none', naddr: undefined },
			draftThreadWorkspaceId: 'ws-9',
			retainedStoryDraftKey: null,
			collectionMetaName: 'River Survey',
			currentUserPubkey: 'pub-a',
		})
		expect(draft).toMatchObject({
			routedDraftThreadOpen: true,
			routeThreadKey: 'map-draft:ws-9',
			routeThreadTitle: 'River Survey',
			readOnly: false,
			canEnsureAuthoringTarget: true,
			authoringActionLabel: 'Send',
		})

		const ownedMap = resolveRouteThreadDescriptor({
			route: { sidebarView: 'datasets', tab: 'thread', focusType: 'geoevent', naddr: 'naddr1map' },
			draftThreadWorkspaceId: null,
			retainedStoryDraftKey: null,
			viewingDatasetTitle: 'City Bike Lanes',
			viewingDatasetPubkey: 'pub-a',
			currentUserPubkey: 'pub-a',
		})
		expect(ownedMap).toMatchObject({
			routedObjectThreadOpen: true,
			routeThreadKey: 'map:naddr1map',
			routeThreadTitle: 'City Bike Lanes',
			readOnly: false,
			canEnsureAuthoringTarget: true,
			authoringActionLabel: 'Edit & send',
		})

		const foreignMap = resolveRouteThreadDescriptor({
			route: { sidebarView: 'datasets', tab: 'thread', focusType: 'geoevent', naddr: 'naddr1map' },
			draftThreadWorkspaceId: null,
			retainedStoryDraftKey: null,
			viewingDatasetTitle: 'City Bike Lanes',
			viewingDatasetPubkey: 'pub-other',
			currentUserPubkey: 'pub-a',
		})
		expect(foreignMap.authoringActionLabel).toBe('Propose & send')

		const beaconThread = resolveRouteThreadDescriptor({
			route: { sidebarView: 'beacons', tab: 'thread', focusType: 'beacon', naddr: 'naddr1b' },
			draftThreadWorkspaceId: null,
			retainedStoryDraftKey: null,
			viewBeaconLabel: 'Summit Team',
			currentUserPubkey: null,
		})
		expect(beaconThread).toMatchObject({
			routeThreadKey: 'live:naddr1b',
			routeThreadTitle: 'Summit Team',
			readOnly: true,
			canEnsureAuthoringTarget: false,
		})

		const storyDraft = resolveRouteThreadDescriptor({
			route: { sidebarView: 'stories', tab: 'thread', focusType: 'none', naddr: undefined },
			draftThreadWorkspaceId: null,
			retainedStoryDraftKey: 'draft-story-1',
			currentUserPubkey: null,
		})
		expect(storyDraft.routeThreadKey).toBe('story-draft:draft-story-1')
	})

	test('computeMobileMapEditing requires mobile + edit route + author stance + dataset surface + draft', () => {
		expect(
			computeMobileMapEditing({
				isMobile: true,
				route: { sidebarView: 'edit', focusType: 'none', edit: false },
				stance: 'author',
				routedThreadOpen: false,
				mobileEntitySurface: 'dataset',
				draftThreadWorkspaceId: 'ws-1',
			}),
		).toBe(true)

		expect(
			computeMobileMapEditing({
				isMobile: true,
				route: { sidebarView: 'edit', focusType: 'geoevent', edit: true },
				stance: 'author',
				routedThreadOpen: false,
				mobileEntitySurface: 'dataset',
				draftThreadWorkspaceId: 'ws-1',
			}),
		).toBe(true)

		expect(
			computeMobileMapEditing({
				isMobile: false,
				route: { sidebarView: 'edit', focusType: 'none', edit: false },
				stance: 'author',
				routedThreadOpen: false,
				mobileEntitySurface: 'dataset',
				draftThreadWorkspaceId: 'ws-1',
			}),
		).toBe(false)

		expect(
			computeMobileMapEditing({
				isMobile: true,
				route: { sidebarView: 'edit', focusType: 'none', edit: false },
				stance: 'author',
				routedThreadOpen: true,
				mobileEntitySurface: 'dataset',
				draftThreadWorkspaceId: 'ws-1',
			}),
		).toBe(false)
	})

	test('resolveAtlasPolicyLabel maps closed, schema, and open governance values', () => {
		expect(resolveAtlasPolicyLabel('closed')).toBe('Only the author adds maps')
		expect(resolveAtlasPolicyLabel('schema')).toBe('Maps must fit the schema')
		expect(resolveAtlasPolicyLabel('open')).toBe('Anyone can add maps')
		expect(resolveAtlasPolicyLabel(undefined)).toBe('Anyone can add maps')
	})
})
