import { nip19 } from 'nostr-tools'
import type { EarthlyBrowseKind } from '../../router/routeContract'
import { ARTICLE_KIND, GEO_EVENT_KIND, MAP_CONTEXT_KIND } from '../nostr/kinds'
import type { ContextEventOGData } from '../og/fetchContextEvent'
import type { GeoEventOGData, SightingOGData, StoryOGData } from '../og/fetchEvent'
import type { BeaconOGData } from '../og/fetchBeacon'
import {
	buildCatalogTitleResolver,
	type SeoAuthorProfile,
	type SeoCatalogItem,
	type SeoCatalogSnapshot,
} from './catalog'
import { escapeHtml, sanitizeSafeUrl } from './escape'
import { renderSafeMarkdownToHtml } from './markdown'

const BROWSE_COPY: Record<EarthlyBrowseKind, { title: string; lead: string }> = {
	stories: {
		title: 'Map Stories on Earthly',
		lead: 'Illustrated geographic essays and narratives paired with interactive GeoJSON maps on Nostr.',
	},
	maps: {
		title: 'GeoJSON Maps & Datasets on Earthly',
		lead: 'Public collaborative GeoJSON maps, trails, historical boundaries, and field datasets published on Nostr.',
	},
	timemaps: {
		title: 'Time Maps on Earthly',
		lead: 'Chronological map series showing how places evolve over time on Nostr.',
	},
	atlases: {
		title: 'Atlases on Earthly',
		lead: 'Curated geographic collections bringing related maps and stories together.',
	},
	sightings: {
		title: 'Temporal Sightings on Earthly',
		lead: 'Time-bounded geographic observations shared across the Earthly Nostr network.',
	},
	maplets: {
		title: 'Maplets on Earthly',
		lead: 'Live interactive map overlays and tools built for Earthly.',
	},
	people: {
		title: 'Contributors on Earthly',
		lead: 'Cartographers, writers, and researchers publishing open maps and stories on Nostr.',
	},
}

export function getBrowseMeta(browseKind: EarthlyBrowseKind): { title: string; lead: string } {
	return BROWSE_COPY[browseKind]
}

function formatDate(epochSeconds: number | undefined): string {
	if (!epochSeconds || !Number.isFinite(epochSeconds)) return ''
	try {
		return new Date(epochSeconds * 1000).toISOString().slice(0, 10)
	} catch {
		return ''
	}
}

function renderTopNav(): string {
	return `<nav class="earthly-ssr__nav" aria-label="Primary">
  <a href="/browse/stories">Stories</a>
  <a href="/browse/maps">Maps</a>
  <a href="/browse/atlases">Atlases</a>
  <a href="/browse/people">People</a>
  <a href="/tour">Tour</a>
</nav>`
}

function renderDocumentNav(): string {
	return `<nav class="earthly-ssr__nav" aria-label="Primary">
  <a href="/">Earthly</a>
  <a href="/browse/stories">Stories</a>
  <a href="/browse/maps">Maps</a>
  <a href="/browse/atlases">Atlases</a>
  <a href="/browse/people">People</a>
  <a href="/tour">Tour</a>
</nav>`
}

/**
 * Wrap interactive map routes in a layout-matched StudioShell frame: 46px top
 * bar + 30vw left margin carrying the real semantic content + subtle map-canvas
 * backdrop. Humans and crawlers see identical visible content with zero layout
 * flash when the interactive canvas hydrates.
 */
function renderStudioShell(contentHtml: string): string {
	return `<div class="earthly-ssr earthly-ssr--studio">
  <header class="earthly-ssr-topbar">
    <a class="earthly-ssr-brand" href="/">Earthly</a>
    ${renderTopNav()}
  </header>
  <div class="earthly-ssr-stage">
    <main class="earthly-ssr-margin">
      ${contentHtml}
    </main>
    <div class="earthly-ssr-canvas" aria-hidden="true"></div>
  </div>
</div>`
}

function renderDocumentShell(contentHtml: string): string {
	return `<main class="earthly-ssr earthly-ssr--document">
  <div class="earthly-ssr__inner">
    ${renderDocumentNav()}
    ${contentHtml}
  </div>
</main>`
}

function renderAuthorLink(
	pubkey: string | undefined,
	profile: SeoAuthorProfile | undefined,
): string {
	if (!pubkey) return ''
	const npub = profile?.npub ?? nip19.npubEncode(pubkey)
	const name = profile?.name ?? `${npub.slice(0, 14)}…`
	return `<a href="/person/${escapeHtml(npub)}">${escapeHtml(name)}</a>`
}

function renderItemCard(item: SeoCatalogItem, profile?: SeoAuthorProfile): string {
	const date = formatDate(item.publishedAt ?? item.createdAt)
	const author = renderAuthorLink(item.pubkey, profile)
	const metaParts = [
		item.type.toUpperCase(),
		date,
		item.featureCount ? `${item.featureCount} features` : '',
	]
		.filter(Boolean)
		.join(' · ')
	return `<li>
  <h3><a href="${escapeHtml(item.path)}">${escapeHtml(item.title)}</a></h3>
  <p>${escapeHtml(item.description.slice(0, 220))}</p>
  <p class="earthly-ssr__meta">${escapeHtml(metaParts)}${author ? ` · By ${author}` : ''}</p>
</li>`
}

function addressToHref(address: string): { href: string; kindLabel: string } | null {
	if (address.startsWith('naddr1')) {
		try {
			const decoded = nip19.decode(address)
			if (decoded.type !== 'naddr') return null
			const bare = nip19.naddrEncode({
				kind: decoded.data.kind,
				pubkey: decoded.data.pubkey,
				identifier: decoded.data.identifier,
			})
			if (decoded.data.kind === GEO_EVENT_KIND) return { href: `/map/${bare}`, kindLabel: 'Map' }
			if (decoded.data.kind === ARTICLE_KIND) return { href: `/read/${bare}`, kindLabel: 'Story' }
			if (decoded.data.kind === MAP_CONTEXT_KIND)
				return { href: `/atlas/${bare}`, kindLabel: 'Atlas' }
		} catch {
			return null
		}
		return null
	}
	const match = address.match(/^(\d+):([0-9a-f]{64}):(.+)$/u)
	if (!match?.[1] || !match[2] || !match[3]) return null
	const kind = Number(match[1])
	const bare = nip19.naddrEncode({ kind, pubkey: match[2], identifier: match[3] })
	if (kind === GEO_EVENT_KIND) return { href: `/map/${bare}`, kindLabel: 'Map' }
	if (kind === ARTICLE_KIND) return { href: `/read/${bare}`, kindLabel: 'Story' }
	if (kind === MAP_CONTEXT_KIND) return { href: `/atlas/${bare}`, kindLabel: 'Atlas' }
	return null
}

export function renderHomeSsrHtml(catalog: SeoCatalogSnapshot): string {
	const stories = catalog.items.filter((item) => item.type === 'story').slice(0, 12)
	const maps = catalog.items.filter((item) => item.type === 'map').slice(0, 12)
	const atlases = catalog.items.filter((item) => item.type === 'atlas').slice(0, 6)

	return renderStudioShell(`<p class="earthly-ssr__kicker">Earthly · Collaborative Maps on Nostr</p>
    <h1>Maps become shared places.</h1>
    <p class="earthly-ssr__lead">Create collaborative GeoJSON maps, publish illustrated map stories, and organize shared atlases over the open Nostr protocol.</p>
    ${
			stories.length > 0
				? `<section aria-labelledby="home-stories">
      <h2 id="home-stories">Featured Map Stories</h2>
      <ul class="earthly-ssr__list">${stories.map((item) => renderItemCard(item, catalog.profiles[item.pubkey])).join('')}</ul>
      <p><a href="/browse/stories">Browse all ${catalog.items.filter((i) => i.type === 'story').length} stories →</a></p>
    </section>`
				: ''
		}
    ${
			maps.length > 0
				? `<section aria-labelledby="home-maps">
      <h2 id="home-maps">Recent Public Maps</h2>
      <ul class="earthly-ssr__list">${maps.map((item) => renderItemCard(item, catalog.profiles[item.pubkey])).join('')}</ul>
      <p><a href="/browse/maps">Browse all ${catalog.items.filter((i) => i.type === 'map').length} maps →</a></p>
    </section>`
				: ''
		}
    ${
			atlases.length > 0
				? `<section aria-labelledby="home-atlases">
      <h2 id="home-atlases">Atlases</h2>
      <ul class="earthly-ssr__list">${atlases.map((item) => renderItemCard(item, catalog.profiles[item.pubkey])).join('')}</ul>
    </section>`
				: ''
		}`)
}

export function renderTourSsrHtml(catalog: SeoCatalogSnapshot): string {
	const featuredStories = catalog.items.filter((item) => item.type === 'story').slice(0, 4)
	return renderDocumentShell(`<p class="earthly-ssr__kicker">Tour Earthly</p>
    <h1>Maps become shared places.</h1>
    <p class="earthly-ssr__lead">See how Earthly turns local knowledge into collaborative GeoJSON maps on Nostr—from drawing a place to writing illustrated stories, commenting on geometry, and collaborating offline on Android.</p>
    <section>
      <h2>Why Earthly</h2>
      <ul class="earthly-ssr__list">
        <li><h3>Draw real GeoJSON</h3><p>Points, lines, polygons, and structured details that stay portable across open mapping tools.</p></li>
        <li><h3>Publish signed Nostr events</h3><p>Replaceable geographic records travel across open Nostr relays with cryptographic authorship.</p></li>
        <li><h3>Talk directly on the geometry</h3><p>Comments, edit proposals, illustrated stories, and temporal sightings stay attached to place.</p></li>
        <li><h3>Field-ready &amp; offline-capable</h3><p>Work on web, desktop, or the Earthly Android app with local peer collaboration when connectivity drops.</p></li>
      </ul>
    </section>
    ${
			featuredStories.length > 0
				? `<section>
      <h2>Explore live examples</h2>
      <ul class="earthly-ssr__list">${featuredStories.map((item) => renderItemCard(item, catalog.profiles[item.pubkey])).join('')}</ul>
    </section>`
				: ''
		}
    <p><a href="/browse/maps">Open the interactive map catalog →</a></p>`)
}

export function renderBrowseSsrHtml(
	browseKind: EarthlyBrowseKind,
	catalog: SeoCatalogSnapshot,
): string {
	const copy = getBrowseMeta(browseKind)
	if (browseKind === 'people') {
		const counts = new Map<string, number>()
		for (const item of catalog.items) {
			counts.set(item.pubkey, (counts.get(item.pubkey) ?? 0) + 1)
		}
		const authors = Array.from(counts.entries())
			.sort((a, b) => b[1] - a[1])
			.slice(0, 100)
		return renderStudioShell(`<p class="earthly-ssr__kicker">Earthly Directory</p>
    <h1>${escapeHtml(copy.title)}</h1>
    <p class="earthly-ssr__lead">${escapeHtml(copy.lead)}</p>
    <ul class="earthly-ssr__list">${authors
			.map(([pubkey, count]) => {
				const profile = catalog.profiles[pubkey]
				const npub = profile?.npub ?? nip19.npubEncode(pubkey)
				const name = profile?.name ?? `${npub.slice(0, 14)}…`
				return `<li><h3><a href="/person/${escapeHtml(npub)}">${escapeHtml(name)}</a></h3>${
					profile?.about ? `<p>${escapeHtml(profile.about.slice(0, 200))}</p>` : ''
				}<p class="earthly-ssr__meta">${count} published item${count === 1 ? '' : 's'}</p></li>`
			})
			.join('')}</ul>`)
	}

	const typeByBrowseKind: Partial<Record<EarthlyBrowseKind, SeoCatalogItem['type']>> = {
		stories: 'story',
		maps: 'map',
		atlases: 'atlas',
		sightings: 'sighting',
	}
	const targetType = typeByBrowseKind[browseKind]
	const items = targetType ? catalog.items.filter((item) => item.type === targetType) : []

	return renderStudioShell(`<p class="earthly-ssr__kicker">Earthly Directory</p>
    <h1>${escapeHtml(copy.title)}</h1>
    <p class="earthly-ssr__lead">${escapeHtml(copy.lead)}</p>
    ${
			items.length > 0
				? `<ul class="earthly-ssr__list">${items.map((item) => renderItemCard(item, catalog.profiles[item.pubkey])).join('')}</ul>`
				: '<p>Interactive catalog loading…</p>'
		}`)
}

export function renderStorySsrHtml(
	story: StoryOGData,
	catalog: SeoCatalogSnapshot,
	ogImageUrl: string,
	layout: 'document' | 'studio' = 'document',
): string {
	const profile = story.authorPubkey ? catalog.profiles[story.authorPubkey] : undefined
	const date = formatDate(story.publishedAt ?? story.createdAt)
	const resolveTitle = buildCatalogTitleResolver(catalog)
	const coverUrl = sanitizeSafeUrl(story.image || ogImageUrl)
	const bodyHtml = story.markdownBody
		? renderSafeMarkdownToHtml(story.markdownBody, { resolveTitle })
		: `<p>${escapeHtml(story.description)}</p>`

	const referencedLinks = story.referencedAddresses
		.map((address) => {
			const target = addressToHref(address)
			if (!target) return null
			const label = resolveTitle(address) ?? `${target.kindLabel} on Earthly`
			return `<li><a href="${escapeHtml(target.href)}">${escapeHtml(label)}</a></li>`
		})
		.filter((value): value is string => value !== null)

	const articleHtml = `<article>
      <header>
        <p class="earthly-ssr__kicker">Story${date ? ` · ${escapeHtml(date)}` : ''}</p>
        <h1>${escapeHtml(story.title)}</h1>
        ${story.description ? `<p class="earthly-ssr__lead">${escapeHtml(story.description)}</p>` : ''}
        ${story.authorPubkey ? `<p class="earthly-ssr__meta">By ${renderAuthorLink(story.authorPubkey, profile)}</p>` : ''}
      </header>
      ${coverUrl ? `<img class="earthly-ssr__cover" src="${escapeHtml(coverUrl)}" alt="${escapeHtml(story.title)}" width="1200" height="630">` : ''}
      <div class="earthly-ssr__prose">
        ${bodyHtml}
      </div>
      ${
				referencedLinks.length > 0
					? `<section aria-labelledby="story-maps">
        <h2 id="story-maps">Maps in this Story</h2>
        <ul class="earthly-ssr__list">${referencedLinks.join('')}</ul>
      </section>`
					: ''
			}
    </article>`
	return layout === 'studio' ? renderStudioShell(articleHtml) : renderDocumentShell(articleHtml)
}

export function renderMapSsrHtml(
	map: GeoEventOGData,
	catalog: SeoCatalogSnapshot,
	ogImageUrl: string,
): string {
	const profile = map.authorPubkey ? catalog.profiles[map.authorPubkey] : undefined
	const date = formatDate(map.createdAt)
	const previewUrl = sanitizeSafeUrl(map.image || ogImageUrl)
	const bboxText = map.bbox
		? `Bounding box: ${map.bbox[1].toFixed(3)}°N, ${map.bbox[0].toFixed(3)}°E to ${map.bbox[3].toFixed(3)}°N, ${map.bbox[2].toFixed(3)}°E`
		: ''
	const features = map.featureSummaries ?? []

	return renderStudioShell(`<article>
      <header>
        <p class="earthly-ssr__kicker">GeoJSON Map${date ? ` · ${escapeHtml(date)}` : ''}</p>
        <h1>${escapeHtml(map.title)}</h1>
        ${map.description ? `<p class="earthly-ssr__lead">${escapeHtml(map.description)}</p>` : ''}
        <p class="earthly-ssr__meta">${[
					map.featureCount ? `${map.featureCount} feature${map.featureCount === 1 ? '' : 's'}` : '',
					bboxText,
				]
					.filter(Boolean)
					.map(escapeHtml)
					.join(
						' · ',
					)}${map.authorPubkey ? ` · By ${renderAuthorLink(map.authorPubkey, profile)}` : ''}</p>
      </header>
      ${previewUrl ? `<img class="earthly-ssr__cover" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(`${map.title} — map preview`)}" width="1200" height="630">` : ''}
      ${
				features.length > 0
					? `<section aria-labelledby="map-features">
        <h2 id="map-features">Mapped Places &amp; Features</h2>
        <ul class="earthly-ssr__list">${features
					.map(
						(feature) =>
							`<li><strong>${escapeHtml(feature.name)}</strong>${
								feature.geometryType
									? ` <span class="earthly-ssr__meta">(${escapeHtml(feature.geometryType)})</span>`
									: ''
							}${feature.description ? `<p>${escapeHtml(feature.description)}</p>` : ''}</li>`,
					)
					.join('')}</ul>
      </section>`
					: ''
			}
    </article>`)
}

export function renderAtlasSsrHtml(
	atlas: ContextEventOGData,
	catalog: SeoCatalogSnapshot,
	ogImageUrl: string,
): string {
	const profile = atlas.authorPubkey ? catalog.profiles[atlas.authorPubkey] : undefined
	const date = formatDate(atlas.createdAt)
	const resolveTitle = buildCatalogTitleResolver(catalog)
	const previewUrl = sanitizeSafeUrl(atlas.image || ogImageUrl)
	const links = atlas.referencedAddresses
		.map((address) => {
			const target = addressToHref(address)
			if (!target) return null
			const label = resolveTitle(address) ?? `${target.kindLabel} on Earthly`
			return `<li><a href="${escapeHtml(target.href)}">${escapeHtml(label)}</a></li>`
		})
		.filter((value): value is string => value !== null)

	return renderStudioShell(`<article>
      <header>
        <p class="earthly-ssr__kicker">Atlas${date ? ` · ${escapeHtml(date)}` : ''}</p>
        <h1>${escapeHtml(atlas.title)}</h1>
        ${atlas.description ? `<p class="earthly-ssr__lead">${escapeHtml(atlas.description)}</p>` : ''}
        ${atlas.authorPubkey ? `<p class="earthly-ssr__meta">Curated by ${renderAuthorLink(atlas.authorPubkey, profile)}</p>` : ''}
      </header>
      ${previewUrl ? `<img class="earthly-ssr__cover" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(`${atlas.title} — atlas preview`)}" width="1200" height="630">` : ''}
      ${
				links.length > 0
					? `<section aria-labelledby="atlas-items">
        <h2 id="atlas-items">Included Maps &amp; Stories</h2>
        <ol class="earthly-ssr__list">${links.join('')}</ol>
      </section>`
					: ''
			}
    </article>`)
}

export function renderSightingSsrHtml(sighting: SightingOGData, ogImageUrl: string): string {
	const date = formatDate(sighting.createdAt)
	const previewUrl = sanitizeSafeUrl(ogImageUrl)
	return renderStudioShell(`<article>
      <p class="earthly-ssr__kicker">Sighting${date ? ` · ${escapeHtml(date)}` : ''}</p>
      <h1>${escapeHtml(sighting.title)}</h1>
      <p class="earthly-ssr__lead">${escapeHtml(sighting.description)}</p>
      ${previewUrl ? `<img class="earthly-ssr__cover" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(sighting.title)}" width="1200" height="630">` : ''}
    </article>`)
}

export function renderLiveSsrHtml(beacon: BeaconOGData, ogImageUrl: string): string {
	const date = formatDate(beacon.createdAt)
	const previewUrl = sanitizeSafeUrl(ogImageUrl)
	return renderStudioShell(`<article>
      <p class="earthly-ssr__kicker">Live Location${date ? ` · ${escapeHtml(date)}` : ''}</p>
      <h1>${escapeHtml(beacon.title)}</h1>
      <p class="earthly-ssr__lead">${escapeHtml(beacon.description)}</p>
      ${previewUrl ? `<img class="earthly-ssr__cover" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(beacon.title)}" width="1200" height="630">` : ''}
    </article>`)
}

export function renderPersonSsrHtml(
	pubkey: string,
	profile: SeoAuthorProfile | undefined,
	items: readonly SeoCatalogItem[],
): string {
	const npub = profile?.npub ?? nip19.npubEncode(pubkey)
	const name = profile?.name ?? `${npub.slice(0, 14)}…`
	const website = sanitizeSafeUrl(profile?.website)
	return renderStudioShell(`<header>
      <p class="earthly-ssr__kicker">Contributor on Earthly</p>
      <h1>${escapeHtml(name)}</h1>
      ${profile?.about ? `<p class="earthly-ssr__lead">${escapeHtml(profile.about)}</p>` : ''}
      <p class="earthly-ssr__meta">${escapeHtml(profile?.nip05 ?? npub)}${
				website
					? ` · <a href="${escapeHtml(website)}" rel="noopener noreferrer ugc">${escapeHtml(website)}</a>`
					: ''
			}</p>
    </header>
    ${
			items.length > 0
				? `<section aria-labelledby="person-work">
      <h2 id="person-work">Published Maps &amp; Stories (${items.length})</h2>
      <ul class="earthly-ssr__list">${items.map((item) => renderItemCard(item, profile)).join('')}</ul>
    </section>`
				: '<p>No indexed public maps or stories yet.</p>'
		}`)
}

export function renderNotFoundSsrHtml(): string {
	return renderDocumentShell(`<p class="earthly-ssr__kicker">404 · Not on the map</p>
    <h1>This path is not on the map</h1>
    <p class="earthly-ssr__lead">The page or Nostr address could not be found, or may have expired.</p>
    <p><a href="/">Open Earthly →</a></p>`)
}
